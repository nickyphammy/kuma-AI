"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readErrorMessage, readNdjson } from "@/lib/ndjson";
import type { VaultIndexStatus } from "@/lib/types";

/** One line of the `/api/vault/index` stream. */
type IndexEvent =
  | { t: "start"; totalFiles: number; changed: number; unchanged: number; removed: number }
  | { t: "file"; relPath: string; title: string; chunks: number; done: number; total: number }
  | { t: "done"; files: number; chunks: number; embedded: number; durationMs: number; warning?: string }
  | { t: "error"; message: string };

export type IndexProgress = { done: number; total: number; current: string };

/**
 * Vault status plus a streaming re-index.
 *
 * Deliberately does not poll. The index only changes when something happens
 * that we already know about — a run finishing, the daemon coming back — so
 * status refreshes on those events instead of on a timer.
 */
export function useVaultIndex(enabled: boolean) {
  const [status, setStatus] = useState<VaultIndexStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const [progress, setProgress] = useState<IndexProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/vault/status", { cache: "no-store" });
      if (!res.ok) {
        setError(await readErrorMessage(res, `Status failed (${res.status}).`));
        return;
      }
      setStatus((await res.json()) as VaultIndexStatus);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read vault status.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The vault itself is readable without the daemon, but the embedding-model
  // check is not — so re-ask once Ollama is reachable again.
  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIndexing(false);
    setProgress(null);
  }, []);

  const reindex = useCallback(
    async (force = false) => {
      if (indexing) return;

      const controller = new AbortController();
      abortRef.current = controller;
      setIndexing(true);
      setProgress(null);
      setError(null);

      try {
        const res = await fetch("/api/vault/index", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          setError(await readErrorMessage(res, `Indexing failed (${res.status}).`));
          return;
        }

        for await (const event of readNdjson<IndexEvent>(res.body)) {
          switch (event.t) {
            case "start":
              setProgress({ done: 0, total: event.changed, current: "" });
              break;
            case "file":
              setProgress({ done: event.done, total: event.total, current: event.title });
              break;
            case "done":
              if (event.warning) setError(event.warning);
              break;
            case "error":
              setError(event.message);
              break;
          }
        }
      } catch (err) {
        // An abort is a deliberate user action, not a failure to report.
        const aborted = err instanceof DOMException && err.name === "AbortError";
        if (!aborted) {
          setError(err instanceof Error ? err.message : "Indexing failed.");
        }
      } finally {
        abortRef.current = null;
        setIndexing(false);
        setProgress(null);
        await refresh();
      }
    },
    [indexing, refresh],
  );

  return { status, loading, indexing, progress, error, reindex, cancel, refresh };
}
