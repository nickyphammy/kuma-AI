/**
 * Server-side Ollama client. Never import this from a "use client" file.
 *
 * Every browser-facing call goes through `src/app/api/ollama/*`, which uses these
 * helpers. That keeps CORS out of the picture and gives us one place to shape errors.
 */
import { KumaError } from "./errors";
import type { InstalledModel, RunningModel } from "./types";

export const OLLAMA_HOST = (process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434").replace(
  /\/+$/,
  "",
);

export const OLLAMA_TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS ?? 600_000);

/** Thrown when the daemon answers with a non-2xx, or cannot be reached at all. */
export class OllamaError extends KumaError {
  constructor(message: string, status = 502) {
    super(message, status);
    this.name = "OllamaError";
  }
}

function unreachableMessage(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|EHOSTUNREACH/i.test(detail)) {
    return `Cannot reach the Ollama daemon at ${OLLAMA_HOST}. Start it with \`ollama serve\`.`;
  }
  return detail;
}

type RequestOptions = {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
};

/** Raw fetch against the daemon. Returns the Response so callers can stream it. */
export async function ollamaFetch(path: string, options: RequestOptions = {}): Promise<Response> {
  const { method = "GET", body, signal, timeoutMs = OLLAMA_TIMEOUT_MS } = options;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", () => controller.abort(), { once: true });
  }

  let res: Response;
  try {
    res = await fetch(`${OLLAMA_HOST}${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });
  } catch (err) {
    clearTimeout(timer);
    if (controller.signal.aborted && !signal?.aborted) {
      throw new OllamaError(`Ollama request to ${path} timed out after ${timeoutMs}ms.`, 504);
    }
    throw new OllamaError(unreachableMessage(err), 503);
  }

  // Streaming callers need the timer cleared only once the body is consumed; for
  // simplicity we clear now and rely on the caller aborting via its own signal.
  clearTimeout(timer);

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let detail = text;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) detail = parsed.error;
    } catch {
      /* keep raw text */
    }
    throw new OllamaError(detail || `Ollama returned ${res.status} for ${path}.`, res.status);
  }

  return res;
}

async function ollamaJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await ollamaFetch(path, options);
  return (await res.json()) as T;
}

/* ------------------------------------------------------------------ */
/* Raw upstream shapes                                                 */
/* ------------------------------------------------------------------ */

type RawDetails = {
  family?: string;
  parameter_size?: string;
  quantization_level?: string;
};

type RawTagModel = {
  name: string;
  model?: string;
  digest: string;
  size: number;
  modified_at: string;
  details?: RawDetails;
};

type RawPsModel = {
  name: string;
  model?: string;
  digest: string;
  size: number;
  size_vram: number;
  expires_at: string;
  details?: RawDetails;
};

/* ------------------------------------------------------------------ */
/* Public helpers                                                      */
/* ------------------------------------------------------------------ */

export async function getVersion(): Promise<string> {
  const data = await ollamaJson<{ version?: string }>("/api/version", { timeoutMs: 5_000 });
  return data.version ?? "unknown";
}

export async function listInstalled(): Promise<InstalledModel[]> {
  const data = await ollamaJson<{ models?: RawTagModel[] }>("/api/tags", { timeoutMs: 15_000 });
  const models = data.models ?? [];
  return models
    .map((m) => ({
      name: m.name,
      digest: m.digest,
      size: m.size ?? 0,
      modifiedAt: m.modified_at ?? new Date().toISOString(),
      family: m.details?.family ?? "unknown",
      parameterSize: m.details?.parameter_size ?? "—",
      quantization: m.details?.quantization_level ?? "—",
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function listRunning(): Promise<RunningModel[]> {
  const data = await ollamaJson<{ models?: RawPsModel[] }>("/api/ps", { timeoutMs: 15_000 });
  const models = data.models ?? [];
  const now = Date.now();

  return models
    .map((m) => {
      const sizeTotal = m.size ?? 0;
      const sizeVram = m.size_vram ?? 0;
      const expiresMs = new Date(m.expires_at ?? 0).getTime();
      return {
        name: m.name,
        digest: m.digest,
        family: m.details?.family ?? "unknown",
        parameterSize: m.details?.parameter_size ?? "—",
        quantization: m.details?.quantization_level ?? "—",
        sizeTotal,
        sizeVram,
        sizeCpu: Math.max(sizeTotal - sizeVram, 0),
        vramPercent: sizeTotal > 0 ? (sizeVram / sizeTotal) * 100 : 0,
        expiresAt: m.expires_at ?? "",
        expiresInSec: Number.isFinite(expiresMs) ? Math.max((expiresMs - now) / 1000, 0) : 0,
      };
    })
    .sort((a, b) => b.sizeTotal - a.sizeTotal);
}

/** Evict a model from memory without touching the weights on disk. */
export async function unloadModel(model: string): Promise<void> {
  await ollamaFetch("/api/generate", {
    method: "POST",
    body: { model, keep_alive: 0 },
    timeoutMs: 30_000,
  });
}

/** Permanently remove a model's weights from disk. */
export async function deleteModel(model: string): Promise<void> {
  await ollamaFetch("/api/delete", {
    method: "DELETE",
    body: { model },
    timeoutMs: 60_000,
  });
}

/** Streaming chat. Returns the raw NDJSON response for passthrough. */
export function streamChat(
  model: string,
  messages: { role: string; content: string }[],
  options: { signal?: AbortSignal; params?: Record<string, unknown> } = {},
): Promise<Response> {
  return ollamaFetch("/api/chat", {
    method: "POST",
    body: { model, messages, stream: true, options: options.params ?? {} },
    signal: options.signal,
  });
}

/** Streaming model download. Returns the raw NDJSON response for passthrough. */
export function streamPull(model: string, signal?: AbortSignal): Promise<Response> {
  return ollamaFetch("/api/pull", {
    method: "POST",
    body: { model, stream: true },
    signal,
  });
}

/* ------------------------------------------------------------------ */
/* Embeddings                                                          */
/* ------------------------------------------------------------------ */

/**
 * A batch of embeddings plus the timing Ollama reports for the call.
 *
 * `vectors[i]` corresponds to `input[i]`. Ordering is guaranteed by the API and
 * verified below, because a silent misalignment here would attach every chunk's
 * text to the wrong vector — a corruption that looks like "retrieval is just bad"
 * rather than like a bug.
 */
export type EmbedResult = {
  vectors: number[][];
  promptTokens: number;
  totalDurationMs: number;
  loadDurationMs: number;
};

type RawEmbedResponse = {
  embeddings?: unknown;
  prompt_eval_count?: number;
  total_duration?: number;
  load_duration?: number;
};

/**
 * A batch of 32 short note chunks embeds in well under a second on CPU. The
 * generous ceiling is for a cold model load (nomic-embed-text is ~274 MB), and
 * it is deliberately far below OLLAMA_TIMEOUT_MS: a fast, clear failure beats a
 * ten-minute hang during an index run.
 */
const EMBED_TIMEOUT_MS = 120_000;

/**
 * Embed one or more strings.
 *
 * Uses `POST /api/embed` (plural). The older `/api/embeddings` takes a single
 * `prompt` string and returns `{ embedding }` — it is deprecated and must not be
 * used here.
 *
 * Passing many inputs in one call is the main indexing-speed lever: the model is
 * loaded once and the batch is processed together. `input` may be empty, in
 * which case no request is made.
 */
export async function embed(
  model: string,
  input: string[],
  options: { signal?: AbortSignal; timeoutMs?: number; truncate?: boolean } = {},
): Promise<EmbedResult> {
  if (input.length === 0) {
    return { vectors: [], promptTokens: 0, totalDurationMs: 0, loadDurationMs: 0 };
  }

  const data = await ollamaJson<RawEmbedResponse>("/api/embed", {
    method: "POST",
    body: {
      model,
      input,
      // Let oversized chunks fail loudly rather than being silently clipped —
      // a truncated chunk embeds to a vector that does not match its stored text.
      truncate: options.truncate ?? false,
    },
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? EMBED_TIMEOUT_MS,
  });

  const vectors = parseEmbeddings(data.embeddings, input.length, model);

  return {
    vectors,
    promptTokens: data.prompt_eval_count ?? 0,
    totalDurationMs: (data.total_duration ?? 0) / 1e6,
    loadDurationMs: (data.load_duration ?? 0) / 1e6,
  };
}

/**
 * Validate the upstream shape before it reaches the vector store.
 *
 * `/api/embed` always returns an array of arrays, even for a single input. A
 * chat model has no embedding head and will error upstream rather than reach
 * here, but a shape mismatch — wrong count, ragged dimensions, a NaN — would
 * otherwise flow into cosine scores and produce plausible-looking nonsense.
 */
function parseEmbeddings(raw: unknown, expected: number, model: string): number[][] {
  if (!Array.isArray(raw)) {
    throw new OllamaError(
      `Ollama returned no embeddings for "${model}". Is it an embedding model?`,
      502,
    );
  }
  if (raw.length !== expected) {
    throw new OllamaError(
      `Ollama returned ${raw.length} embeddings for ${expected} inputs.`,
      502,
    );
  }

  const vectors: number[][] = [];
  let dims = 0;

  for (const [i, vector] of raw.entries()) {
    if (!Array.isArray(vector) || vector.length === 0) {
      throw new OllamaError(`Embedding ${i} from "${model}" is empty or not an array.`, 502);
    }
    if (dims === 0) {
      dims = vector.length;
    } else if (vector.length !== dims) {
      throw new OllamaError(
        `Embeddings from "${model}" have inconsistent dimensions (${dims} vs ${vector.length}).`,
        502,
      );
    }
    for (const value of vector) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new OllamaError(`Embedding ${i} from "${model}" contains a non-finite value.`, 502);
      }
    }
    vectors.push(vector as number[]);
  }

  return vectors;
}

/**
 * Probe the dimension of a model's embeddings.
 *
 * Recorded in the index header so a later run can detect that the embedding
 * model changed and rebuild, rather than mixing two incompatible vector spaces.
 */
export async function embeddingDimensions(model: string): Promise<number> {
  const { vectors } = await embed(model, ["dimension probe"], { timeoutMs: EMBED_TIMEOUT_MS });
  const dims = vectors[0]?.length ?? 0;
  if (dims === 0) {
    throw new OllamaError(`Could not determine embedding dimensions for "${model}".`, 502);
  }
  return dims;
}
