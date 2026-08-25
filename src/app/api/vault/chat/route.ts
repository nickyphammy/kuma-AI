/**
 * Chat grounded in the vault.
 *
 * Emits a tagged NDJSON envelope rather than passing Ollama's bytes through,
 * because this route contributes events of its own — retrieval status and the
 * source list. Every line still flushes as it is produced, so per-token latency
 * matches the plain chat route.
 *
 * Line order is fixed and not incidental: retrieval completes before generation
 * begins, so `sources` is always the line before the first token. The UI can
 * therefore show what grounded the answer while the answer is still being
 * written.
 */
import { ndjsonResponse, errorResponse, readJsonBody } from "../../_shared";
import { KumaError } from "@/lib/errors";
import { streamChat } from "@/lib/ollama";
import { readNdjson } from "@/lib/ndjson";
import { buildChatStats, type RawOllamaFinal } from "@/lib/stats";
import { getRagTuning } from "@/lib/rag/config";
import { retrieve } from "@/lib/rag/retrieve";
import { buildRagMessages } from "@/lib/rag/prompt";
import type { ChatMessage, ChatRole, VaultChunkRef } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 3600;

const VALID_ROLES = new Set<ChatRole>(["system", "user", "assistant"]);

/**
 * Notes shown when a turn answered without the vault.
 *
 * Only faults appear here. `no-match` is deliberately absent: with vault search
 * on by default it would fire on every ordinary question, and the empty sources
 * list already conveys that the vault was not used. A message that appears on
 * almost every turn stops being read.
 *
 * The honesty rule still holds — an ungrounded answer never claims grounding,
 * and anything actually broken still announces itself.
 */
const REASON_NOTE: Record<string, string> = {
  "not-configured": "No vault is configured — answered without it.",
  "index-empty": "Your vault isn't indexed yet — answered without it.",
  "embed-failed": "Couldn't search your vault just now — answered without it.",
};

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const model = parseModel(body.model);
    const messages = parseMessages(body.messages);
    const tuning = getRagTuning();

    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const query = lastUser?.content ?? "";

    return ndjsonResponse(stream(model, messages, query, tuning, request.signal));
  } catch (err) {
    return errorResponse(err);
  }
}

async function* stream(
  model: string,
  messages: ChatMessage[],
  query: string,
  tuning: ReturnType<typeof getRagTuning>,
  signal: AbortSignal,
): AsyncGenerator<unknown> {
  // A cold embedding model takes seconds to load. Without this the UI would sit
  // on a bare "thinking…" with no idea it is searching rather than generating.
  yield { t: "status", stage: "embedding-query" };

  const result = await retrieve(query, { signal });

  const sources: VaultChunkRef[] = result.chunks;
  yield {
    t: "sources",
    chunks: sources,
    reason: result.reason,
    retrievalMs: result.retrievalMs,
    contextChars: result.contextChars,
    // Never let an ungrounded answer pass for a grounded one.
    note: result.reason ? (REASON_NOTE[result.reason] ?? null) : null,
  };

  yield { t: "status", stage: "generating" };

  const prompt = buildRagMessages(messages, sources);

  const upstream = await streamChat(model, prompt, {
    signal,
    // Never leave this to Ollama's default of 4096: the retrieved context plus a
    // growing conversation crosses it within a few turns, and Ollama truncates
    // from the left — dropping the system message and the context block first,
    // with no error anywhere.
    params: { num_ctx: tuning.numCtx },
  });

  if (!upstream.body) {
    yield { t: "error", message: "Ollama returned an empty stream." };
    return;
  }

  type ChatChunk = RawOllamaFinal & {
    message?: { content?: string };
    done?: boolean;
    error?: string;
  };

  for await (const chunk of readNdjson<ChatChunk>(upstream.body)) {
    if (chunk.error) {
      yield { t: "error", message: chunk.error };
      return;
    }
    const delta = chunk.message?.content;
    if (delta) yield { t: "token", v: delta };
    if (chunk.done) yield { t: "done", stats: buildChatStats(chunk) };
  }
}

function parseModel(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new KumaError("`model` is required and must be a non-empty string.", 400);
  }
  return raw.trim();
}

function parseMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new KumaError("`messages` must be a non-empty array.", 400);
  }

  return raw.map((entry, i) => {
    if (typeof entry !== "object" || entry === null) {
      throw new KumaError(`Message ${i} must be an object.`, 400);
    }
    const { role, content } = entry as { role?: unknown; content?: unknown };
    if (typeof role !== "string" || !VALID_ROLES.has(role as ChatRole)) {
      throw new KumaError(`Message ${i} has an invalid role.`, 400);
    }
    if (typeof content !== "string") {
      throw new KumaError(`Message ${i} must have string content.`, 400);
    }
    return { role: role as ChatRole, content };
  });
}
