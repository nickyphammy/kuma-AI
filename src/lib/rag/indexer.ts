/**
 * Build and refresh the vault index.
 *
 * Reads notes, never writes them. Every write goes to `KUMA_DATA_DIR`.
 *
 * Two properties matter more than speed:
 *
 *   - **Incremental.** Re-indexing an unchanged vault should cost a few
 *     hundred `stat` calls, not a few hundred embedding requests.
 *   - **Resumable.** If the daemon dies at note 60 of 116, those 60 are already
 *     on disk and the next run picks up from there. The difference between an
 *     annoyance and starting over.
 */
import { embed, embeddingDimensions } from "@/lib/ollama";
import { RagError } from "@/lib/errors";
import { getRagTuning, getVaultConfig } from "./config";
import { listVaultFiles, readVaultFile } from "./vault";
import { parseNote } from "./chunk";
import { documentPrefix } from "./embedPrefix";
import {
  getStore,
  persistStore,
  resetStore,
  type FileEntry,
  type VectorRecord,
} from "./store";

export type IndexEvent =
  | {
      t: "start";
      totalFiles: number;
      changed: number;
      unchanged: number;
      removed: number;
      model: string;
    }
  | { t: "file"; relPath: string; title: string; chunks: number; done: number; total: number }
  | {
      t: "done";
      files: number;
      chunks: number;
      embedded: number;
      skipped: number;
      removed: number;
      durationMs: number;
      warning?: string;
    }
  | { t: "error"; message: string };

/** Flush to disk every N files so a crash costs at most this much work. */
const FLUSH_EVERY_FILES = 20;

// Module-level rather than per-request: two concurrent index runs over the same
// store would interleave upserts and double the embedding work.
let indexing = false;

export function isIndexing(): boolean {
  return indexing;
}

/** Cheap staleness check — `stat` only, no reads, no embeddings. */
export async function computeStaleness(): Promise<{ changed: number; removed: number }> {
  const config = await getVaultConfig();
  if (!config.configured) return { changed: 0, removed: 0 };

  const tuning = getRagTuning();
  const store = await getStore();
  const { files } = await listVaultFiles(config.root, tuning);

  const seen = new Set<string>();
  let changed = 0;

  for (const file of files) {
    seen.add(file.relPath);
    const entry = store.getFile(file.relPath);
    if (!entry || entry.mtimeMs !== file.mtimeMs || entry.size !== file.size) changed++;
  }

  const removed = store.allFiles().filter((f) => !seen.has(f.relPath)).length;
  return { changed, removed };
}

/**
 * Run an index pass, yielding progress as it goes.
 *
 * Yields rather than returns so the route can stream progress without the
 * indexer knowing anything about HTTP.
 */
export async function* runIndex(
  options: { force?: boolean; signal?: AbortSignal } = {},
): AsyncGenerator<IndexEvent> {
  if (indexing) {
    throw new RagError("An index run is already in progress.", 409);
  }

  const config = await getVaultConfig();
  if (!config.configured) {
    yield { t: "error", message: config.reason };
    return;
  }

  const tuning = getRagTuning();
  const started = Date.now();
  indexing = true;

  let embedded = 0;
  let skipped = 0;
  let removed = 0;
  let dirty = false;

  try {
    const store = await getStore();

    // The index header pins the embedding model, its dimension, and the vault
    // root. If any changed, the stored vectors describe a different space (or a
    // different vault) and comparing against them is meaningless — rebuild.
    const previous = store.stats();
    const modelChanged =
      previous.embedModel !== null && previous.embedModel !== tuning.embedModel;
    const vaultChanged = previous.vaultRoot !== null && previous.vaultRoot !== config.root;
    const force = options.force || modelChanged || vaultChanged;

    if (modelChanged || vaultChanged) {
      await resetStore();
    }

    const dims = await embeddingDimensions(tuning.embedModel);
    store.setHeader({ embedModel: tuning.embedModel, dims, vaultRoot: config.root });

    const { files, skipped: walkSkipped } = await listVaultFiles(config.root, tuning);
    skipped += walkSkipped.length;

    // Deletions first: a note removed from the vault should leave the index
    // even if the run is later interrupted.
    const present = new Set(files.map((f) => f.relPath));
    for (const entry of store.allFiles()) {
      if (present.has(entry.relPath)) continue;
      store.deleteByPath(entry.relPath);
      removed++;
      dirty = true;
    }

    // Tier 1: mtime + size. Matching means we never open the file at all.
    const candidates = force
      ? files
      : files.filter((file) => {
          const entry = store.getFile(file.relPath);
          return !entry || entry.mtimeMs !== file.mtimeMs || entry.size !== file.size;
        });

    yield {
      t: "start",
      totalFiles: files.length,
      changed: candidates.length,
      unchanged: files.length - candidates.length,
      removed,
      model: tuning.embedModel,
    };

    const prefix = documentPrefix(tuning.embedModel);
    let done = 0;
    let sinceFlush = 0;

    for (const file of candidates) {
      throwIfAborted(options.signal);

      const { text, hash } = await readVaultFile(config.root, file.relPath);
      const entry = store.getFile(file.relPath);

      // Tier 2: content hash. Absorbs `touch`, git checkouts, and Obsidian
      // rewriting metadata — the mtime moved but the note did not.
      if (!force && entry && entry.hash === hash) {
        // Record the new stamp so the cheap tier-1 check succeeds next run
        // instead of re-reading this file forever.
        store.touchFile(file.relPath, file.mtimeMs, file.size);
        dirty = true;
        done++;
        skipped++;
        yield {
          t: "file",
          relPath: file.relPath,
          title: file.title,
          chunks: entry.chunkIds.length,
          done,
          total: candidates.length,
        };
        continue;
      }

      const parsed = parseNote(file.relPath, text);

      if (parsed.chunks.length === 0) {
        store.deleteByPath(file.relPath);
        dirty = true;
        done++;
        yield {
          t: "file",
          relPath: file.relPath,
          title: parsed.title,
          chunks: 0,
          done,
          total: candidates.length,
        };
        continue;
      }

      const vectors = await embedInBatches(
        tuning.embedModel,
        parsed.chunks.map((c) => `${prefix}${c.embedText}`),
        tuning.embedBatch,
        options.signal,
      );

      const items = parsed.chunks.map((chunk, i) => {
        const record: VectorRecord = {
          id: `${file.relPath}#${chunk.ordinal}`,
          relPath: file.relPath,
          title: parsed.title,
          heading: chunk.heading,
          breadcrumb: chunk.breadcrumb,
          ordinal: chunk.ordinal,
          text: chunk.text,
          charCount: chunk.charCount,
          links: chunk.links,
        };
        return { record, vector: vectors[i] };
      });

      const fileEntry: FileEntry = {
        relPath: file.relPath,
        mtimeMs: file.mtimeMs,
        size: file.size,
        hash,
        chunkIds: items.map((i) => i.record.id),
      };

      store.upsertFile(fileEntry, items);
      embedded += items.length;
      dirty = true;
      done++;
      sinceFlush++;

      yield {
        t: "file",
        relPath: file.relPath,
        title: parsed.title,
        chunks: items.length,
        done,
        total: candidates.length,
      };

      if (sinceFlush >= FLUSH_EVERY_FILES) {
        await persistStore();
        sinceFlush = 0;
      }
    }

    let warning: string | undefined;
    if (dirty) {
      const result = await persistStore();
      if (!result.ok) warning = result.error;
      dirty = false;
    }

    const stats = store.stats();
    yield {
      t: "done",
      files: stats.files,
      chunks: stats.chunks,
      embedded,
      skipped,
      removed,
      durationMs: Date.now() - started,
      ...(warning ? { warning } : {}),
    };
  } catch (err) {
    // Whatever we managed to embed is worth keeping: the next run resumes from
    // here rather than starting over.
    if (dirty) await persistStore().catch(() => undefined);
    const message = err instanceof Error ? err.message : "Indexing failed.";
    if (!/abort/i.test(message)) yield { t: "error", message };
  } finally {
    indexing = false;
  }
}

/**
 * Embed a note's chunks, batching so one HTTP round trip covers many chunks.
 *
 * A note usually fits in a single batch; the loop matters for the occasional
 * long note that splits into more chunks than the batch size.
 */
async function embedInBatches(
  model: string,
  inputs: string[],
  batchSize: number,
  signal?: AbortSignal,
): Promise<Float32Array[]> {
  const out: Float32Array[] = [];

  for (let i = 0; i < inputs.length; i += batchSize) {
    throwIfAborted(signal);
    const { vectors } = await embed(model, inputs.slice(i, i + batchSize), { signal });
    for (const vector of vectors) out.push(Float32Array.from(vector));
  }

  return out;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("aborted");
}
