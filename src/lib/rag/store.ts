/**
 * The vector index: chunk metadata plus one embedding per chunk.
 *
 * ## Where it lives
 *
 * Everything is written under `KUMA_DATA_DIR` (default `./data`), which is
 * gitignored and dockerignored. **Nothing here ever writes to the vault.**
 *
 * Two files rather than one:
 *
 *   data/vault-index.json  header + file manifest + chunk metadata
 *   data/vault-index.bin   every vector, Float32, concatenated in record order
 *
 * Serialising ~180k floats as JSON numbers costs several MB of text and loses
 * precision unless every digit is written. The binary sidecar is exact, an order
 * of magnitude smaller, and loads with a single read and one `Float32Array`
 * view. Both files are same-machine artefacts, so endianness never crosses a
 * boundary; a vault re-index rebuilds them from scratch anyway.
 *
 * ## Why brute force
 *
 * A vault of a few hundred notes yields a few hundred vectors. Scoring all of
 * them is a dot product per vector — well under a millisecond — which beats any
 * approximate index once you count its load time, and costs zero dependencies.
 * `VectorStore` is the seam: if a vault ever grows a hundredfold, swap the
 * implementation and nothing above this file changes.
 */
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { getDataDir } from "./config";

/** Bump when the on-disk layout changes; older indexes are then discarded. */
const INDEX_VERSION = 1;

export type VectorRecord = {
  /** `${relPath}#${ordinal}` */
  id: string;
  relPath: string;
  title: string;
  heading: string;
  breadcrumb: string;
  ordinal: number;
  text: string;
  charCount: number;
  /** Wikilink targets, kept for future graph expansion. */
  links: string[];
};

export type SearchHit = VectorRecord & { score: number };

/** One indexed file, for incremental change detection. */
export type FileEntry = {
  relPath: string;
  mtimeMs: number;
  size: number;
  hash: string;
  chunkIds: string[];
};

export type IndexStats = {
  files: number;
  chunks: number;
  dims: number | null;
  embedModel: string | null;
  vaultRoot: string | null;
  updatedAt: string | null;
};

export type SearchOptions = {
  minScore?: number;
  /** Cap hits from any one note so a long note cannot fill the context. */
  maxPerNote?: number;
};

export interface VectorStore {
  size(): number;
  stats(): IndexStats;
  getFile(relPath: string): FileEntry | undefined;
  allFiles(): FileEntry[];
  /** Replace one file's chunks atomically. */
  upsertFile(entry: FileEntry, items: { record: VectorRecord; vector: Float32Array }[]): void;
  deleteByPath(relPath: string): void;
  /** Record a new mtime/size for an unchanged file, without re-embedding it. */
  touchFile(relPath: string, mtimeMs: number, size: number): void;
  /** A few distinct note titles, for showing what is actually in the vault. */
  sampleTitles(count: number): string[];
  search(query: Float32Array, k: number, options?: SearchOptions): SearchHit[];
  clear(): void;
  /** Record which model and vault this index describes. */
  setHeader(header: { embedModel: string; dims: number; vaultRoot: string }): void;
}

type StoredHeader = {
  version: number;
  embedModel: string | null;
  dims: number | null;
  vaultRoot: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  recordCount: number;
};

class MemoryVectorStore implements VectorStore {
  private records = new Map<string, VectorRecord>();
  private vectors = new Map<string, Float32Array>();
  private files = new Map<string, FileEntry>();
  private header: StoredHeader = {
    version: INDEX_VERSION,
    embedModel: null,
    dims: null,
    vaultRoot: null,
    createdAt: null,
    updatedAt: null,
    recordCount: 0,
  };

  size(): number {
    return this.records.size;
  }

  stats(): IndexStats {
    return {
      files: this.files.size,
      chunks: this.records.size,
      dims: this.header.dims,
      embedModel: this.header.embedModel,
      vaultRoot: this.header.vaultRoot,
      updatedAt: this.header.updatedAt,
    };
  }

  getFile(relPath: string): FileEntry | undefined {
    return this.files.get(relPath);
  }

  allFiles(): FileEntry[] {
    return [...this.files.values()];
  }

  setHeader(header: { embedModel: string; dims: number; vaultRoot: string }): void {
    this.header = {
      ...this.header,
      ...header,
      version: INDEX_VERSION,
      createdAt: this.header.createdAt ?? new Date().toISOString(),
    };
  }

  /**
   * Swap a file's chunks in one synchronous block.
   *
   * JavaScript is single-threaded, so a concurrent `search` observes either the
   * complete old file or the complete new one — never a half-written mix.
   */
  upsertFile(entry: FileEntry, items: { record: VectorRecord; vector: Float32Array }[]): void {
    this.deleteByPath(entry.relPath);

    for (const { record, vector } of items) {
      this.records.set(record.id, record);
      // Normalised at insert so search is a dot product: no per-query norm, no
      // division, and scores are directly comparable across chunks.
      this.vectors.set(record.id, normalise(vector));
    }

    this.files.set(entry.relPath, { ...entry, chunkIds: items.map((i) => i.record.id) });
    this.touch();
  }

  touchFile(relPath: string, mtimeMs: number, size: number): void {
    const entry = this.files.get(relPath);
    if (!entry) return;
    this.files.set(relPath, { ...entry, mtimeMs, size });
    this.touch();
  }

  deleteByPath(relPath: string): void {
    const existing = this.files.get(relPath);
    if (!existing) return;
    for (const id of existing.chunkIds) {
      this.records.delete(id);
      this.vectors.delete(id);
    }
    this.files.delete(relPath);
    this.touch();
  }

  /**
   * Distinct note titles, evenly spaced through the index.
   *
   * Spaced rather than random so the suggestions are stable across reloads —
   * starter prompts that reshuffle on every refresh read as noise — and so they
   * span the vault instead of clustering at whichever notes sorted first.
   */
  sampleTitles(count: number): string[] {
    if (count <= 0) return [];

    const titles: string[] = [];
    const seen = new Set<string>();
    for (const record of this.records.values()) {
      if (seen.has(record.title)) continue;
      seen.add(record.title);
      titles.push(record.title);
    }
    if (titles.length <= count) return titles;

    const step = titles.length / count;
    return Array.from({ length: count }, (_, i) => titles[Math.floor(i * step)]);
  }

  search(query: Float32Array, k: number, options: SearchOptions = {}): SearchHit[] {
    const { minScore = 0, maxPerNote = Number.POSITIVE_INFINITY } = options;
    if (k <= 0 || this.records.size === 0) return [];

    const normalisedQuery = normalise(query);
    const scored: SearchHit[] = [];

    for (const [id, vector] of this.vectors) {
      const record = this.records.get(id);
      if (!record) continue;
      // Both sides are unit vectors, so the dot product IS the cosine.
      const score = dot(normalisedQuery, vector);
      if (score < minScore) continue;
      scored.push({ ...record, score });
    }

    scored.sort((a, b) => b.score - a.score);

    const perNote = new Map<string, number>();
    const hits: SearchHit[] = [];

    for (const hit of scored) {
      const used = perNote.get(hit.relPath) ?? 0;
      if (used >= maxPerNote) continue;
      perNote.set(hit.relPath, used + 1);
      hits.push(hit);
      if (hits.length >= k) break;
    }

    return hits;
  }

  clear(): void {
    this.records.clear();
    this.vectors.clear();
    this.files.clear();
    this.header = {
      version: INDEX_VERSION,
      embedModel: null,
      dims: null,
      vaultRoot: null,
      createdAt: null,
      updatedAt: null,
      recordCount: 0,
    };
  }

  private touch(): void {
    this.header.updatedAt = new Date().toISOString();
    this.header.recordCount = this.records.size;
  }

  /* -------------------------------------------------------------- */
  /* Serialisation                                                   */
  /* -------------------------------------------------------------- */

  toDisk(): { meta: string; vectors: Buffer } {
    const ids = [...this.records.keys()];
    const dims = this.header.dims ?? 0;
    const buffer = Buffer.alloc(ids.length * dims * Float32Array.BYTES_PER_ELEMENT);

    ids.forEach((id, i) => {
      const vector = this.vectors.get(id);
      if (!vector) return;
      Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).copy(
        buffer,
        i * dims * Float32Array.BYTES_PER_ELEMENT,
      );
    });

    const meta = {
      header: { ...this.header, recordCount: ids.length },
      files: [...this.files.values()],
      // Order matters: records line up with vector slots in the .bin sidecar.
      records: ids.map((id) => this.records.get(id)),
    };

    return { meta: JSON.stringify(meta), vectors: buffer };
  }

  loadFromDisk(meta: unknown, vectors: Buffer): void {
    this.clear();
    if (!isStoredMeta(meta)) return;

    const dims = meta.header.dims ?? 0;
    if (dims <= 0) return;

    this.header = meta.header;

    meta.records.forEach((record, i) => {
      const start = i * dims * Float32Array.BYTES_PER_ELEMENT;
      const end = start + dims * Float32Array.BYTES_PER_ELEMENT;
      if (end > vectors.byteLength) return;
      // Copy rather than view: a view would pin the whole file buffer in memory
      // and inherit any byteOffset misalignment.
      const vector = new Float32Array(dims);
      Buffer.from(vector.buffer).set(vectors.subarray(start, end));
      this.records.set(record.id, record);
      this.vectors.set(record.id, vector);
    });

    for (const file of meta.files) this.files.set(file.relPath, file);
  }
}

/* ------------------------------------------------------------------ */
/* Vector maths                                                        */
/* ------------------------------------------------------------------ */

function normalise(vector: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < vector.length; i++) sum += vector[i] * vector[i];
  const magnitude = Math.sqrt(sum);
  // A zero vector cannot be normalised; return it unchanged so it simply never
  // matches anything rather than producing NaN scores.
  if (magnitude === 0 || !Number.isFinite(magnitude)) return vector;

  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = vector[i] / magnitude;
  return out;
}

function dot(a: Float32Array, b: Float32Array): number {
  const length = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < length; i++) sum += a[i] * b[i];
  return sum;
}

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

function metaPath(): string {
  return path.join(getDataDir(), "vault-index.json");
}

function vectorsPath(): string {
  return path.join(getDataDir(), "vault-index.bin");
}

export type LoadOutcome =
  | { ok: true }
  | { ok: false; reason: "missing" | "stale" | "corrupt"; detail: string };

let lastLoad: LoadOutcome = { ok: false, reason: "missing", detail: "Index not loaded yet." };

/** Why the index on disk was not usable, if it was not. */
export function lastLoadOutcome(): LoadOutcome {
  return lastLoad;
}

async function loadStore(): Promise<VectorStore> {
  const store = new MemoryVectorStore();

  let metaRaw: string;
  let vectors: Buffer;
  try {
    metaRaw = await readFile(metaPath(), "utf8");
    vectors = await readFile(vectorsPath());
  } catch {
    lastLoad = { ok: false, reason: "missing", detail: "No index on disk yet." };
    return store;
  }

  let meta: unknown;
  try {
    meta = JSON.parse(metaRaw);
  } catch {
    lastLoad = { ok: false, reason: "corrupt", detail: "Index metadata is not valid JSON." };
    return store;
  }

  if (!isStoredMeta(meta)) {
    lastLoad = { ok: false, reason: "corrupt", detail: "Index metadata has an unexpected shape." };
    return store;
  }

  if (meta.header.version !== INDEX_VERSION) {
    lastLoad = {
      ok: false,
      reason: "stale",
      detail: `Index was written by an older version (${meta.header.version}).`,
    };
    return store;
  }

  store.loadFromDisk(meta, vectors);
  lastLoad = { ok: true };
  return store;
}

/**
 * Cached on `globalThis` rather than in a module variable.
 *
 * Next.js dev-mode replaces module registries on hot reload, which would
 * silently drop a loaded index and trigger a surprise rebuild. Caching the
 * *promise* also collapses concurrent first-touch loads from two simultaneous
 * requests into one read.
 *
 * This assumes a single server process, which matches `output: "standalone"` and
 * the project's explicit non-goal of clustered deployment.
 */
const globalCache = globalThis as typeof globalThis & {
  __kumaVaultStore?: Promise<VectorStore>;
};

export function getStore(): Promise<VectorStore> {
  globalCache.__kumaVaultStore ??= loadStore();
  return globalCache.__kumaVaultStore;
}

/**
 * Write the index to `data/`.
 *
 * Written to a temp file and renamed, so a crash mid-write leaves the previous
 * index intact rather than a truncated one. A permission failure is reported
 * rather than thrown: the in-memory index still works for this session, and the
 * UI says so instead of losing the run.
 */
export async function persistStore(): Promise<{ ok: true } | { ok: false; error: string }> {
  const store = (await getStore()) as MemoryVectorStore;
  const dir = getDataDir();

  try {
    await mkdir(dir, { recursive: true });
    const { meta, vectors } = store.toDisk();

    const metaTmp = `${metaPath()}.tmp`;
    const vectorsTmp = `${vectorsPath()}.tmp`;

    await writeFile(metaTmp, meta, "utf8");
    await writeFile(vectorsTmp, vectors);
    await rename(metaTmp, metaPath());
    await rename(vectorsTmp, vectorsPath());

    lastLoad = { ok: true };
    return { ok: true };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    const detail =
      code === "EACCES" || code === "EPERM"
        ? `Cannot write the index to ${dir} — check directory permissions.`
        : err instanceof Error
          ? err.message
          : "Could not write the index.";
    return { ok: false, error: detail };
  }
}

/** Drop the index from memory and disk. Used when the embedding model changes. */
export async function resetStore(): Promise<void> {
  const store = await getStore();
  store.clear();
  await Promise.allSettled([unlink(metaPath()), unlink(vectorsPath())]);
  lastLoad = { ok: false, reason: "missing", detail: "Index was reset." };
}

/** Discard the cached store so the next call reloads from disk. */
export function invalidateStoreCache(): void {
  globalCache.__kumaVaultStore = undefined;
}

/* ------------------------------------------------------------------ */
/* Narrowing                                                           */
/* ------------------------------------------------------------------ */

type StoredMeta = { header: StoredHeader; files: FileEntry[]; records: VectorRecord[] };

function isStoredMeta(value: unknown): value is StoredMeta {
  if (typeof value !== "object" || value === null) return false;
  const meta = value as Partial<StoredMeta>;
  return (
    typeof meta.header === "object" &&
    meta.header !== null &&
    Array.isArray(meta.files) &&
    Array.isArray(meta.records)
  );
}
