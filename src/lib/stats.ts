/**
 * Convert Ollama's final chat chunk into UI-ready stats.
 *
 * Pure, and shared: the plain chat path converts on the client, while the RAG
 * route converts server-side so Ollama's raw nanosecond field names never reach
 * the browser.
 */
import type { ChatStats } from "./types";

/** The counters Ollama attaches to the `done` line of a chat stream. */
export type RawOllamaFinal = {
  total_duration?: number;
  load_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
  eval_duration?: number;
};

export function buildChatStats(raw: RawOllamaFinal): ChatStats {
  const evalTokens = raw.eval_count ?? 0;
  const evalDurationNs = raw.eval_duration ?? 0;

  return {
    totalDurationMs: (raw.total_duration ?? 0) / 1e6,
    loadDurationMs: (raw.load_duration ?? 0) / 1e6,
    promptTokens: raw.prompt_eval_count ?? 0,
    evalTokens,
    tokensPerSecond: evalDurationNs > 0 ? evalTokens / (evalDurationNs / 1e9) : 0,
  };
}
