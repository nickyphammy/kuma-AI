"use client";

import { useCallback, useRef, useState } from "react";
import type { ChatMessage, ChatStats, UiMessage, VaultChunkRef } from "@/lib/types";
import { readErrorMessage, readNdjson } from "@/lib/ndjson";
import { buildChatStats, type RawOllamaFinal } from "@/lib/stats";

/**
 * A line from either chat endpoint.
 *
 * `/api/ollama/chat` relays Ollama's own shape; `/api/vault/chat` emits a tagged
 * envelope because it adds events Ollama has no equivalent for. Rather than fork
 * the reader, both are normalised into one event type below.
 */
/**
 * Ollama's own line shape, relayed byte-for-byte by `/api/ollama/chat`.
 *
 * Note that `message` here is an object. The tagged envelope also has a
 * `message` field but it holds a plain string, so the two shapes must be
 * narrowed on `t` before either field is read — never merged into one type.
 */
type PassthroughLine = RawOllamaFinal & {
  message?: { role?: string; content?: string };
  done?: boolean;
  error?: string;
};

/** The tagged envelope emitted by `/api/vault/chat`. */
type TaggedLine =
  | { t: "token"; v?: string }
  | { t: "sources"; chunks?: VaultChunkRef[]; reason?: string | null; note?: string | null }
  | { t: "status"; stage?: string }
  | { t: "done"; stats?: ChatStats }
  | { t: "error"; message?: string }
  | { t: string };

type RawLine = PassthroughLine | TaggedLine;

type ChatEvent =
  | { kind: "token"; text: string }
  | { kind: "sources"; chunks: VaultChunkRef[]; note: string | null }
  | { kind: "status"; stage: string }
  | { kind: "done"; stats: ChatStats }
  | { kind: "error"; message: string };

function isTagged(line: RawLine): line is TaggedLine {
  return typeof (line as TaggedLine).t === "string";
}

/**
 * Map either wire shape onto one event.
 *
 * Unknown `t` values return null and are ignored, which is what makes adding a
 * new line type a non-breaking change for older clients.
 */
function normalizeChatLine(line: RawLine): ChatEvent | null {
  if (isTagged(line)) {
    switch (line.t) {
      case "token": {
        const { v } = line as { v?: string };
        return v ? { kind: "token", text: v } : null;
      }
      case "sources": {
        const { chunks, note } = line as { chunks?: VaultChunkRef[]; note?: string | null };
        return { kind: "sources", chunks: chunks ?? [], note: note ?? null };
      }
      case "status": {
        const { stage } = line as { stage?: string };
        return { kind: "status", stage: stage ?? "" };
      }
      case "done": {
        const { stats } = line as { stats?: ChatStats };
        return { kind: "done", stats: stats ?? buildChatStats({}) };
      }
      case "error": {
        const { message } = line as { message?: string };
        return { kind: "error", message: message ?? "Generation failed." };
      }
      default:
        return null;
    }
  }

  if (line.error) return { kind: "error", message: line.error };
  const delta = line.message?.content;
  if (delta) return { kind: "token", text: delta };
  if (line.done) return { kind: "done", stats: buildChatStats(line) };
  return null;
}

function newId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function useChat(model: string | null, options: { rag?: boolean } = {}) {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [lastSources, setLastSources] = useState<VaultChunkRef[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const rag = options.rag ?? false;

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setStage(null);
  }, []);

  const reset = useCallback(() => {
    stop();
    setMessages([]);
    setLastSources([]);
  }, [stop]);

  const send = useCallback(
    async (text: string) => {
      const prompt = text.trim();
      if (!prompt || !model || streaming) return;

      const userMessage: UiMessage = { id: newId(), role: "user", content: prompt };
      const assistantId = newId();
      const assistantMessage: UiMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        model,
      };

      // Snapshot history before the optimistic append so we send clean payload.
      const history: ChatMessage[] = [...messages, userMessage].map((m) => ({
        role: m.role,
        content: m.content,
      }));

      setMessages((prev) => [...prev, userMessage, assistantMessage]);
      setStreaming(true);
      // Set locally rather than waiting for the server's own "status" line.
      // Browsers hold back tiny stream chunks until more data follows, so that
      // line does not arrive until the much larger `sources` line flushes it
      // through — by which point retrieval has already finished and the label
      // would be stale. On a RAG turn retrieval is always the first phase, so
      // the client can say so without being told.
      setStage(rag ? "embedding-query" : null);

      const controller = new AbortController();
      abortRef.current = controller;

      const patch = (updater: (m: UiMessage) => UiMessage) => {
        setMessages((prev) => prev.map((m) => (m.id === assistantId ? updater(m) : m)));
      };

      try {
        const res = await fetch(rag ? "/api/vault/chat" : "/api/ollama/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, messages: history }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const message = await readErrorMessage(res, `Request failed (${res.status}).`);
          patch((m) => ({ ...m, error: message }));
          return;
        }

        for await (const line of readNdjson<RawLine>(res.body)) {
          const event = normalizeChatLine(line);
          if (!event) continue;

          switch (event.kind) {
            case "token":
              patch((m) => ({ ...m, content: m.content + event.text }));
              break;
            case "sources":
              // Attached to the message so an old citation stays resolvable even
              // after the context has rolled out of the prompt.
              patch((m) => ({
                ...m,
                sources: event.chunks,
                ragNote: event.note ?? undefined,
              }));
              setLastSources(event.chunks);
              break;
            case "status":
              setStage(event.stage);
              break;
            case "done":
              patch((m) => ({ ...m, stats: event.stats }));
              break;
            case "error":
              patch((m) => ({ ...m, error: event.message }));
              return;
          }
        }
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === "AbortError";
        if (!aborted) {
          const message = err instanceof Error ? err.message : "Generation failed.";
          patch((m) => ({ ...m, error: message }));
        }
      } finally {
        abortRef.current = null;
        setStreaming(false);
        setStage(null);
      }
    },
    [messages, model, rag, streaming],
  );

  return { messages, streaming, stage, lastSources, send, stop, reset };
}
