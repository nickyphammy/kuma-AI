/**
 * Task prefixes for asymmetric embedding models.
 *
 * Some embedding models are trained so that a stored passage and a search query
 * are encoded differently, and expect a short task prefix to say which is which.
 * `nomic-embed-text` is the common one: `search_document: ` on what you index,
 * `search_query: ` on what you search with.
 *
 * Omitting them does not fail. It quietly degrades every single retrieval, by an
 * amount that is invisible without a baseline to compare against — which is
 * exactly why this lives in one module that both the indexer and the retriever
 * call, rather than as a string literal at two call sites that can drift apart.
 *
 * Models that do not use prefixes get empty strings and are unaffected.
 */

type TaskPrefix = { document: string; query: string };

/**
 * Keyed by the model's base name — the part before any `:` tag — so that
 * `nomic-embed-text` and `nomic-embed-text:latest` both resolve. `ollama pull`
 * installs the `:latest` form, so matching only the bare name would miss the
 * model as it actually exists on disk.
 */
const PREFIXES: Record<string, TaskPrefix> = {
  "nomic-embed-text": { document: "search_document: ", query: "search_query: " },
  // mxbai-embed-large asks for an instruction on the query side only.
  "mxbai-embed-large": {
    document: "",
    query: "Represent this sentence for searching relevant passages: ",
  },
  // bge-m3, all-minilm and friends are symmetric: no prefix.
};

function lookup(model: string): TaskPrefix {
  const base = model.split(":")[0].trim().toLowerCase();
  return PREFIXES[base] ?? { document: "", query: "" };
}

/** Prefix for text being stored in the index. */
export function documentPrefix(model: string): string {
  return lookup(model).document;
}

/** Prefix for a search query. */
export function queryPrefix(model: string): string {
  return lookup(model).query;
}
