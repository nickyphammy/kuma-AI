/**
 * Turn a markdown note into embeddable chunks.
 *
 * Pure functions over strings — this module never touches the filesystem and
 * never modifies a note. It receives text that `vault.ts` already read.
 *
 * The rules below are shaped by real Obsidian notes rather than by a generic
 * markdown spec. Two are load-bearing enough to call out here:
 *
 *   - `---` is frontmatter ONLY on line 1. Obsidian users routinely use `---`
 *     as a horizontal rule above a "Related:/Source:" footer. A parser that
 *     splits on the first `---` anywhere deletes the body of such a note.
 *   - The trailing link footer is stripped from embedded text but kept as
 *     metadata. It is near-identical boilerplate across a whole vault, so
 *     embedding it drags every note's vector toward the same centroid and
 *     makes unrelated notes look similar.
 */

export type Chunk = {
  /** Position within the note. Chunk id is `${relPath}#${ordinal}`. */
  ordinal: number;
  /** Deepest heading for this chunk; "" for content before any heading. */
  heading: string;
  /** "Note title › H2 › H3" — prepended to embedText, never shown twice. */
  breadcrumb: string;
  /** Clean display text, shown in citations. */
  text: string;
  /** What actually gets embedded: breadcrumb + flattened wikilinks. */
  embedText: string;
  charCount: number;
  /** Wikilink targets found in this chunk, for future graph expansion. */
  links: string[];
};

export type ParsedNote = {
  title: string;
  /** Populated only when the note genuinely opens with `---` on line 1. */
  frontmatter: Record<string, string>;
  chunks: Chunk[];
  /** Every wikilink target in the note, body and footer, deduped. */
  links: string[];
  /** Targets from the stripped Related:/Source: footer specifically. */
  footerLinks: string[];
};

export type ChunkOptions = {
  /** Ceiling for a section-level chunk once a note has been split. */
  maxChars?: number;
  /** Sections below this merge forward rather than embedding alone. */
  minChars?: number;
  /** Carried across a hard split mid-prose so a straddling answer survives. */
  overlapChars?: number;
  /** A note at or under this size stays whole. See `parseNote`. */
  wholeNoteMaxChars?: number;
};

const DEFAULTS = {
  maxChars: 1200,
  minChars: 250,
  overlapChars: 150,
  // ~700 tokens. Atomic notes — one note, one concept — retrieve far better
  // whole than sliced: a question about the concept should surface the entire
  // note, not whichever heading happened to match. Above this the note is
  // long enough that its sections are probably separable ideas, and splitting
  // starts to pay for itself.
  wholeNoteMaxChars: 2800,
} as const;

/** Footer labels that mark a trailing link block rather than prose. */
const FOOTER_LABEL = /^(Related|Sources?|See also|Backlinks|Up|Next|Prev(ious)?)\s*:/i;

/** How far from the end of a note we will look for a footer rule. */
const FOOTER_SEARCH_CHARS = 800;

/**
 * `[[Target]]`, `[[Target|Alias]]`, `[[Target#Heading]]`, `![[Embed]]`.
 * Capture 1 is the target, capture 2 the alias when present.
 */
const WIKILINK = /!?\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|([^\]]*))?\]\]/g;

export function parseNote(
  relPath: string,
  rawText: string,
  options: ChunkOptions = {},
): ParsedNote {
  const opts = { ...DEFAULTS, ...options };

  const { frontmatter, body } = splitFrontmatter(rawText);
  const { body: withoutFooter, footerLinks } = stripLinkFooter(body);
  const title = resolveTitle(relPath, withoutFooter);

  // A whole-note chunk is already the size we want it to be. Running it through
  // enforceSize would re-split it at the *section* ceiling and undo the point.
  const whole = wholeNoteSection(withoutFooter, title, opts);
  const sized = whole ? [whole] : enforceSize(splitIntoSections(withoutFooter, title), opts);

  const chunks: Chunk[] = sized.map((section, ordinal) => {
    // Flattened for display too: a citation snippet reading "[[Target|Alias]]"
    // is noise. This matches what Obsidian renders, and the raw targets are
    // preserved in `links` regardless.
    const flat = flattenWikilinks(section.text.trim());
    const text = flat.text;
    const breadcrumb = [title, ...section.headingStack].join(" › ");

    return {
      ordinal,
      heading: section.headingStack.at(-1) ?? "",
      breadcrumb,
      text,
      // The breadcrumb is what makes an isolated fragment retrievable: a bare
      // bullet list under "## Key points" means nothing without its note title.
      embedText: `${breadcrumb}\n\n${flat.text}`,
      charCount: text.length,
      links: flat.targets,
    };
  });

  const links = dedupe([...chunks.flatMap((c) => c.links), ...footerLinks]);

  return { title, frontmatter, chunks, links, footerLinks };
}

/* ------------------------------------------------------------------ */
/* Frontmatter                                                         */
/* ------------------------------------------------------------------ */

/**
 * Split YAML frontmatter from the body — but only when the note genuinely
 * opens with it.
 *
 * The line-1 requirement is the whole point. A `---` anywhere else is a
 * horizontal rule, and treating it as a frontmatter delimiter would swallow
 * everything above it.
 *
 * Only flat `key: value` pairs at zero indentation are read. That is enough for
 * `tags:` and `aliases:` and avoids a YAML dependency; nested structures are
 * ignored rather than half-parsed.
 */
function splitFrontmatter(text: string): {
  frontmatter: Record<string, string>;
  body: string;
} {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return { frontmatter: {}, body: text };

  // A lone `---` on line 1 with no closing delimiter is a horizontal rule, not
  // an unterminated block. Bail rather than consuming the note.
  const limit = Math.min(lines.length, 200);
  let close = -1;
  for (let i = 1; i < limit; i++) {
    if (lines[i].trim() === "---") {
      close = i;
      break;
    }
  }
  if (close === -1) return { frontmatter: {}, body: text };

  const frontmatter: Record<string, string> = {};
  for (const line of lines.slice(1, close)) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (match) frontmatter[match[1]] = match[2].trim();
  }

  return { frontmatter, body: lines.slice(close + 1).join("\n") };
}

/* ------------------------------------------------------------------ */
/* Link footer                                                         */
/* ------------------------------------------------------------------ */

/**
 * Remove a trailing `---` rule followed only by `Related:` / `Source:` lines.
 *
 * The guard is deliberately strict: *every* non-blank line after the rule must
 * look like a footer label. If even one line is prose, the block is real content
 * and is left alone. Stripping a real section would silently lose note content,
 * which is far worse than embedding a little boilerplate.
 */
function stripLinkFooter(body: string): { body: string; footerLinks: string[] } {
  const searchFrom = Math.max(0, body.length - FOOTER_SEARCH_CHARS);
  const lines = body.split("\n");

  // Walk backwards to the last fence-depth-zero rule within the search window.
  const fenceDepthAt = computeFenceState(lines);
  let ruleIndex = -1;
  let offset = body.length;

  for (let i = lines.length - 1; i >= 0; i--) {
    offset -= lines[i].length + (i > 0 ? 1 : 0);
    if (offset < searchFrom) break;
    if (fenceDepthAt[i]) continue;
    if (/^-{3,}\s*$/.test(lines[i].trim())) {
      ruleIndex = i;
      break;
    }
  }

  if (ruleIndex === -1) return { body, footerLinks: [] };

  const after = lines.slice(ruleIndex + 1);
  const meaningful = after.filter((l) => l.trim() !== "");
  if (meaningful.length === 0) return { body, footerLinks: [] };
  if (!meaningful.every((l) => FOOTER_LABEL.test(l.trim()))) {
    return { body, footerLinks: [] };
  }

  return {
    body: lines.slice(0, ruleIndex).join("\n"),
    footerLinks: flattenWikilinks(after.join("\n")).targets,
  };
}

/* ------------------------------------------------------------------ */
/* Sectioning                                                          */
/* ------------------------------------------------------------------ */

type Section = { headingStack: string[]; text: string };

/**
 * Mark which lines sit inside a fenced code block.
 *
 * Without this, a `#` comment inside a shell snippet reads as a heading and a
 * `---` inside YAML reads as a rule. Fences close on a run of the same
 * character at least as long as the one that opened them.
 */
function computeFenceState(lines: string[]): boolean[] {
  const inFence: boolean[] = new Array(lines.length).fill(false);
  let fence: { char: string; length: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const match = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (!fence && match) {
      fence = { char: match[1][0], length: match[1].length };
      inFence[i] = true;
      continue;
    }
    if (fence && match && match[1][0] === fence.char && match[1].length >= fence.length) {
      inFence[i] = true;
      fence = null;
      continue;
    }
    inFence[i] = fence !== null;
  }

  return inFence;
}

/**
 * Keep the note whole if it is small enough, otherwise return null and let the
 * caller split it along its headings.
 *
 * Whole is the better default for an atomic-note vault: the embedding then
 * represents the entire idea, and a citation opens a complete note rather than
 * whichever heading happened to match. Splitting only starts to pay for itself
 * once a note is long enough that its sections are genuinely separable.
 *
 * A leading `# Title` is dropped because the breadcrumb already carries it —
 * keeping both would repeat the title twice in the embedded text.
 */
function wholeNoteSection(
  body: string,
  title: string,
  opts: Required<ChunkOptions>,
): Section | null {
  const trimmed = stripLeadingTitle(body, title).trim();
  if (trimmed === "" || trimmed.length > opts.wholeNoteMaxChars) return null;
  return { headingStack: [], text: trimmed };
}

/** Drop a leading H1 when it just restates the note title. */
function stripLeadingTitle(body: string, title: string): string {
  const lines = body.split("\n");
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first === -1) return body;

  const match = /^#\s+(.*)$/.exec(lines[first]);
  if (!match || stripInline(match[1]) !== title) return body;

  return lines.slice(first + 1).join("\n");
}

/** Split on ATX headings, carrying a heading stack down the document. */
function splitIntoSections(body: string, title: string): Section[] {
  const lines = body.split("\n");
  const inFence = computeFenceState(lines);

  const sections: Section[] = [];
  let stack: { level: number; text: string }[] = [];
  let buffer: string[] = [];

  const flush = () => {
    const text = buffer.join("\n").trim();
    if (text) sections.push({ headingStack: stack.map((h) => h.text), text });
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const heading = inFence[i] ? null : /^(#{1,6})\s+(.*)$/.exec(lines[i]);

    if (heading) {
      flush();
      const level = heading[1].length;
      const text = heading[2].trim();

      // An H1 matching the note title is the title itself, not a section.
      if (level === 1 && stripInline(text) === title && sections.length === 0) {
        stack = [];
        continue;
      }

      stack = stack.filter((h) => h.level < level);
      stack.push({ level, text: stripInline(text) });
      continue;
    }

    buffer.push(lines[i]);
  }

  flush();
  return sections;
}

/** Remove wikilink brackets and inline emphasis from a heading. */
function stripInline(text: string): string {
  return flattenWikilinks(text).text.replace(/[*_`]/g, "").trim();
}

/* ------------------------------------------------------------------ */
/* Size enforcement                                                    */
/* ------------------------------------------------------------------ */

/**
 * Bring every section within the target size band.
 *
 * Oversized sections split on paragraph boundaries, falling back to sentence
 * boundaries for a single runaway paragraph. Undersized sections merge forward
 * into the next sibling — a 60-character "## Why it matters" stub embeds to a
 * vector with almost no signal.
 *
 * Overlap is applied only when hard-splitting prose, where an answer might
 * straddle the cut. Between genuinely distinct sections it would just waste
 * budget.
 */
function enforceSize(sections: Section[], opts: Required<ChunkOptions>): Section[] {
  const split: Section[] = [];

  for (const section of sections) {
    if (section.text.length <= opts.maxChars) {
      split.push(section);
      continue;
    }
    for (const piece of splitOversized(section.text, opts)) {
      split.push({ headingStack: section.headingStack, text: piece });
    }
  }

  // Merge undersized sections forward. Consecutive sections nearly always have
  // *different* headings ("## Key points" then "## Why it matters"), so
  // requiring an identical heading path would mean nothing ever merges and
  // every stub embeds alone with almost no signal.
  //
  // Merging across headings is therefore allowed, with two corrections that
  // keep the result honest: the breadcrumb drops to the deepest shared
  // ancestor, so it never claims content it no longer covers, and the absorbed
  // heading is re-inserted into the text so its wording is not lost.
  const merged: Section[] = [];

  for (const section of split) {
    const previous = merged.at(-1);
    const shouldMerge =
      previous &&
      previous.text.length < opts.minChars &&
      previous.text.length + section.text.length <= opts.maxChars;

    if (shouldMerge) {
      const shared = commonPrefix(previous.headingStack, section.headingStack);
      const absorbed = section.headingStack.slice(shared.length);
      const heading = absorbed.length > 0 ? `${absorbed.join(" › ")}\n` : "";
      previous.text = `${previous.text}\n\n${heading}${section.text}`;
      previous.headingStack = shared;
      continue;
    }

    merged.push({ ...section, headingStack: [...section.headingStack] });
  }

  return merged.filter((s) => s.text.trim() !== "");
}

function commonPrefix(a: string[], b: string[]): string[] {
  const shared: string[] = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) break;
    shared.push(a[i]);
  }
  return shared;
}

/** Split a long section on paragraph, then sentence, boundaries. */
function splitOversized(text: string, opts: Required<ChunkOptions>): string[] {
  const units = splitPreservingFences(text);
  const pieces: string[] = [];
  let current = "";

  const push = () => {
    if (current.trim()) pieces.push(current.trim());
    current = "";
  };

  for (const unit of units) {
    if (current && current.length + unit.length + 2 > opts.maxChars) {
      // Carry a little context forward so a boundary-straddling answer is not
      // lost. Only meaningful mid-prose, which is exactly where we are.
      const tail = trailingWords(current, opts.overlapChars);
      push();
      current = tail;
    }

    if (unit.length > opts.maxChars) {
      // A single paragraph over budget: fall back to sentences.
      for (const sentence of unit.split(/(?<=[.!?])\s+/)) {
        if (current && current.length + sentence.length + 1 > opts.maxChars) push();
        current = current ? `${current} ${sentence}` : sentence;
      }
      continue;
    }

    current = current ? `${current}\n\n${unit}` : unit;
  }

  push();
  return pieces;
}

/**
 * Take roughly `budget` characters from the end of `text`, starting at a word
 * boundary.
 *
 * A raw `slice(-n)` lands mid-word and produces overlap that opens with a
 * fragment like "utputs." — noise in the embedding and visibly broken in a
 * citation snippet.
 */
function trailingWords(text: string, budget: number): string {
  const tail = text.slice(-budget);
  const boundary = tail.search(/\s/);
  return (boundary === -1 ? tail : tail.slice(boundary + 1)).trimStart();
}

/**
 * Split into paragraphs, treating a fenced code block as one atomic unit so a
 * snippet is never cut in half.
 */
function splitPreservingFences(text: string): string[] {
  const lines = text.split("\n");
  const inFence = computeFenceState(lines);

  const units: string[] = [];
  let buffer: string[] = [];

  const flush = () => {
    const joined = buffer.join("\n").trim();
    if (joined) units.push(joined);
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    if (!inFence[i] && lines[i].trim() === "") {
      flush();
      continue;
    }
    buffer.push(lines[i]);
  }

  flush();
  return units;
}

/* ------------------------------------------------------------------ */
/* Title and wikilinks                                                 */
/* ------------------------------------------------------------------ */

/**
 * Prefer the note's own H1, fall back to the filename.
 *
 * Filenames in a vault are usually highly semantic ("Brier Score.md"), so the
 * fallback is strong rather than a last resort.
 */
function resolveTitle(relPath: string, body: string): string {
  const lines = body.split("\n");
  const inFence = computeFenceState(lines);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === "") continue;
    // A note may open with a horizontal rule before its heading. Step over
    // rules rather than giving up on the first non-blank line.
    if (/^-{3,}$/.test(line) || /^(\*\s*){3,}$/.test(line)) continue;
    if (inFence[i]) break;

    const match = /^#\s+(.*)$/.exec(line);
    return match ? stripInline(match[1]) : fileStem(relPath);
  }

  return fileStem(relPath);
}

function fileStem(relPath: string): string {
  const base = relPath.split("/").at(-1) ?? relPath;
  return base.replace(/\.(md|markdown)$/i, "");
}

/**
 * Replace `[[Target|Alias]]` with its display text and collect the targets.
 *
 * The brackets are noise to an embedding model, but the words inside carry real
 * signal, so the link is flattened rather than removed. Targets are returned
 * separately: they are the vault's graph edges, and this vault's structure lives
 * entirely in them.
 */
export function flattenWikilinks(text: string): { text: string; targets: string[] } {
  const targets: string[] = [];

  const flattened = text.replace(WIKILINK, (_match, target: string, alias?: string) => {
    const cleanTarget = target.trim();
    if (cleanTarget) targets.push(cleanTarget);
    const display = (alias ?? "").trim() || cleanTarget;
    return display;
  });

  return { text: flattened, targets: dedupe(targets) };
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}
