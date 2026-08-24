/**
 * Read-only reader for an Obsidian vault.
 *
 * ══════════════════════════════════════════════════════════════════════════
 *  THIS MODULE IS READ-ONLY. IT MUST NEVER MODIFY THE VAULT.
 * ══════════════════════════════════════════════════════════════════════════
 *
 * The vault belongs to Obsidian. kumaUI indexes it and nothing more: it never
 * creates, writes, renames, moves, deletes, or changes the permissions of any
 * file or directory inside `root`.
 *
 * That guarantee is structural, not a promise to be careful:
 *
 *   1. This module imports exactly two filesystem functions — `readdir` and
 *      `readFile` — plus `stat`. No `writeFile`, `mkdir`, `rename`, `rm`,
 *      `unlink`, `copyFile`, `chmod`, or `open` is imported, so no write can be
 *      reached from here even by mistake.
 *   2. Every read passes `flag: "r"` explicitly. Opening for read never creates
 *      or truncates, and stating the flag makes an accidental change to `"w"`
 *      or `"a"` visible in review rather than silent.
 *   3. Nothing in the module's public surface accepts content to write. The
 *      exports are `listVaultFiles`, `readVaultFile`, and `obsidianUri`.
 *   4. Symlinks are skipped during the walk, so the index can never reach a
 *      file outside the vault root — and neither can anything built from it.
 *   5. Under Docker the vault is bind-mounted `:ro`, making it a kernel
 *      guarantee rather than a convention.
 *
 * The only writes this feature performs anywhere are to `KUMA_DATA_DIR`
 * (default `./data`), which holds the index. That directory is gitignored and
 * lives outside the vault.
 *
 * If you are adding a feature that needs to write a note, it does not belong in
 * this module, and it does not belong in kumaUI.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { VaultError } from "@/lib/errors";
import { safeVaultPath, type RagTuning } from "./config";

export type VaultFile = {
  /** Vault-relative, always forward slashes. The stable index key. */
  relPath: string;
  absPath: string;
  /** Filename stem. The chunker may refine this from an H1. */
  title: string;
  mtimeMs: number;
  size: number;
};

export type VaultScan = {
  files: VaultFile[];
  /** Files skipped with the reason, surfaced in the UI rather than swallowed. */
  skipped: { relPath: string; reason: string }[];
};

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);

/**
 * Directories that are never vault content. Dot-prefixed entries are already
 * skipped wholesale (which covers `.obsidian`, `.trash`, `.git`, `.DS_Store`);
 * these are the non-dot cases worth guarding in case someone points the vault
 * path at a source repository.
 */
const SKIP_DIRECTORIES = new Set(["node_modules", ".next", "out", "build", "dist"]);

/**
 * Walk the vault and return every markdown file.
 *
 * Iterative rather than recursive: a deep or pathological tree should not risk
 * the call stack. Directories are traversed in sorted order so the returned
 * list is stable between runs, which keeps index diffs readable.
 */
export async function listVaultFiles(root: string, tuning: RagTuning): Promise<VaultScan> {
  const files: VaultFile[] = [];
  const skipped: VaultScan["skipped"] = [];
  const queue: string[] = [root];

  while (queue.length > 0) {
    const dir = queue.shift() as string;

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      // An unreadable subdirectory should not abort the whole scan — report it
      // and index everything else.
      const code = (err as NodeJS.ErrnoException | null)?.code ?? "unknown";
      skipped.push({ relPath: toRelPath(root, dir), reason: `unreadable directory (${code})` });
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      // One rule covers .obsidian/, .trash/, .git/, .DS_Store and friends.
      if (entry.name.startsWith(".")) continue;

      const abs = path.join(dir, entry.name);

      // Skipped rather than followed: prevents both symlink cycles and any path
      // that would resolve outside the vault root.
      if (entry.isSymbolicLink()) {
        skipped.push({ relPath: toRelPath(root, abs), reason: "symlink" });
        continue;
      }

      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        queue.push(abs);
        continue;
      }

      if (!entry.isFile()) continue;
      if (!MARKDOWN_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;

      const relPath = toRelPath(root, abs);

      let info;
      try {
        info = await stat(abs);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code ?? "unknown";
        skipped.push({ relPath, reason: `unreadable file (${code})` });
        continue;
      }

      if (info.size > tuning.maxFileBytes) {
        skipped.push({
          relPath,
          reason: `larger than ${Math.round(tuning.maxFileBytes / 1024)} KB`,
        });
        continue;
      }

      // Turns a mistyped vault path — say, "/" — into an error message instead
      // of an out-of-memory crash twenty minutes later.
      if (files.length >= tuning.maxFiles) {
        throw new VaultError(
          `Found more than ${tuning.maxFiles} markdown files under the vault path. ` +
            `Is KUMA_VAULT_PATH pointing at your vault and not a parent directory?`,
          400,
        );
      }

      files.push({
        relPath,
        absPath: abs,
        title: path.basename(entry.name, path.extname(entry.name)),
        mtimeMs: info.mtimeMs,
        size: info.size,
      });
    }
  }

  return { files, skipped };
}

/**
 * Read one note and hash it.
 *
 * The hash is taken over the *normalised* text, so a line-ending change alone
 * does not look like an edit and force a needless re-embed. This is the third
 * tier of change detection, behind mtime and size.
 */
export async function readVaultFile(
  root: string,
  relPath: string,
): Promise<{ text: string; hash: string }> {
  const abs = safeVaultPath(root, relPath);

  // flag "r" — open for reading. Never creates, never truncates. Stated
  // explicitly so that changing it would be a visible edit, not a default.
  const raw = await readFile(abs, { encoding: "utf8", flag: "r" });
  const text = normalise(raw);

  return { text, hash: createHash("sha256").update(text, "utf8").digest("hex") };
}

/** Strip a UTF-8 BOM and normalise line endings to `\n`. */
function normalise(raw: string): string {
  const withoutBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return withoutBom.replace(/\r\n?/g, "\n");
}

/** Vault-relative path with forward slashes, whatever the platform. */
function toRelPath(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join("/");
}

/**
 * Build a link that opens a note in Obsidian.
 *
 * Both components must be URI-encoded: vault and note names routinely contain
 * spaces, ampersands, and parentheses, any of which would break the link.
 * Obsidian expects the path without its `.md` extension.
 */
export function obsidianUri(vaultName: string, relPath: string): string {
  const withoutExtension = relPath.replace(/\.(md|markdown)$/i, "");
  return (
    `obsidian://open?vault=${encodeURIComponent(vaultName)}` +
    `&file=${encodeURIComponent(withoutExtension)}`
  );
}
