/**
 * Find the note chunks most relevant to a question.
 *
 * Reads the in-memory index only — never the vault, never the disk.
 */
import { embed } from "@/lib/ollama";
import { getRagTuning, getVaultConfig } from "./config";
import { queryPrefix } from "./embedPrefix";
import { getStore } from "./store";
import { obsidianUri } from "./vault";
import type { VaultChunkRef } from "@/lib/types";

/**
 * Why a retrieval came back empty. Never `null` alongside zero chunks — the UI
 * has to be able to say *why* the vault was not used, rather than letting an
 * ungrounded answer pass for a grounded one.
 */
export type RetrievalReason =
  | "not-configured"
  | "index-empty"
  | "no-match"
  | "embed-failed"
  | "empty-query";

export type RetrievalResult = {
  chunks: VaultChunkRef[];
  reason: RetrievalReason | null;
  retrievalMs: number;
  /** Characters of note text admitted to the prompt. */
  contextChars: number;
  totalChunksInIndex: number;
};

export type RetrieveOptions = {
  topK?: number;
  minScore?: number;
  /** Pass 1 to disable the relative cut and see the raw ranking. */
  scoreDrop?: number;
  contextChars?: number;
  signal?: AbortSignal;
};

export async function retrieve(
  query: string,
  options: RetrieveOptions = {},
): Promise<RetrievalResult> {
  const started = Date.now();
  const tuning = getRagTuning();

  const topK = options.topK ?? tuning.topK;
  const minScore = options.minScore ?? tuning.minScore;
  const scoreDrop = options.scoreDrop ?? tuning.scoreDrop;
  const budget = options.contextChars ?? tuning.contextChars;

  const empty = (reason: RetrievalReason, totalChunks = 0): RetrievalResult => ({
    chunks: [],
    reason,
    retrievalMs: Date.now() - started,
    contextChars: 0,
    totalChunksInIndex: totalChunks,
  });

  if (query.trim() === "") return empty("empty-query");

  const config = await getVaultConfig();
  if (!config.configured) return empty("not-configured");

  const store = await getStore();
  const total = store.size();
  if (total === 0) return empty("index-empty");

  let queryVector: Float32Array;
  try {
    const { vectors } = await embed(tuning.embedModel, [`${queryPrefix(tuning.embedModel)}${query}`], {
      signal: options.signal,
    });
    if (!vectors[0]) return empty("embed-failed", total);
    queryVector = Float32Array.from(vectors[0]);
  } catch {
    // A failed retrieval must never eat the user's question — the caller
    // proceeds ungrounded and says so.
    return empty("embed-failed", total);
  }

  // Over-fetch with no floor, then decide relevance here: the store should rank,
  // not adjudicate. Retrieving extra lets the budget rather than topK decide the
  // cut when notes vary in length.
  const hits = store.search(queryVector, topK * 3, { maxPerNote: 2 });
  if (hits.length === 0) return empty("no-match", total);

  // Step one: is this question about the vault at all? Judged on the best hit
  // alone. If the strongest note in the whole vault is only weakly related, the
  // honest answer is that nothing matched — not the four least-irrelevant notes.
  const best = hits[0].score;
  if (best < minScore) return empty("no-match", total);

  // Step two: how much supporting context does the best hit bring with it?
  const relevant = hits.filter((hit) => hit.score >= best - scoreDrop);

  const chunks: VaultChunkRef[] = [];
  let used = 0;

  for (const hit of relevant) {
    if (chunks.length >= topK) break;
    // Always admit the top hit: a single note longer than the whole budget
    // should still be the answer rather than yielding nothing.
    if (chunks.length > 0 && used + hit.charCount > budget) continue;

    used += hit.charCount;
    chunks.push({
      id: hit.id,
      relPath: hit.relPath,
      title: hit.title,
      heading: hit.heading,
      snippet: hit.text,
      score: hit.score,
      obsidianUri: obsidianUri(config.vaultName, hit.relPath),
    });
  }

  return {
    chunks,
    reason: null,
    retrievalMs: Date.now() - started,
    contextChars: used,
    totalChunksInIndex: total,
  };
}
