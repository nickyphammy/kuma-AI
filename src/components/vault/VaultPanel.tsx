"use client";

import { AlertCircle, Library, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { VaultChunkRef } from "@/lib/types";
import type { IndexProgress } from "@/hooks/useVaultIndex";
import type { VaultIndexStatus } from "@/lib/types";
import { VaultStatusCard } from "./VaultStatusCard";
import { RetrievedChunkRow } from "./RetrievedChunkRow";

type Props = {
  status: VaultIndexStatus | null;
  indexing: boolean;
  progress: IndexProgress | null;
  error: string | null;
  onReindex: (force?: boolean) => void;
  onCancel: () => void;
  onPullEmbedModel: () => void;
  /** Chunks retrieved for the most recent question. */
  sources: VaultChunkRef[];
};

export function VaultPanel({
  status,
  indexing,
  progress,
  error,
  onReindex,
  onCancel,
  onPullEmbedModel,
  sources,
}: Props) {
  // Nothing to index means the button would only produce a confusing no-op.
  const canIndex =
    status?.configured === true && status.files > 0 && status.embedModelInstalled !== false;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-3 border-b border-[var(--color-border)] p-4">
        {status ? (
          <VaultStatusCard status={status} onPullEmbedModel={onPullEmbedModel} />
        ) : (
          <p className="text-xs text-[var(--color-fg-subtle)]">Checking your vault…</p>
        )}

        {indexing ? (
          <div className="space-y-1.5">
            <Progress
              value={progress && progress.total > 0 ? (progress.done / progress.total) * 100 : 0}
              indeterminate={!progress || progress.total === 0}
            />
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate font-mono text-[10px] text-[var(--color-fg-subtle)]">
                {progress
                  ? `${progress.done}/${progress.total} ${progress.current}`
                  : "starting…"}
              </p>
              <Button variant="ghost" size="sm" onClick={onCancel} title="Stop indexing">
                <X className="h-3.5 w-3.5" />
                Stop
              </Button>
            </div>
          </div>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="w-full"
            onClick={() => onReindex(false)}
            disabled={!canIndex}
            title={canIndex ? "Only changed notes are re-embedded" : "Nothing to index yet"}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {status?.chunks ? "Re-index changed notes" : "Index vault"}
          </Button>
        )}

        {error && (
          <p className="flex items-start gap-1.5 text-[11px] text-[var(--color-danger)]">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
            {error}
          </p>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-4 py-3">
          <Library className="h-4 w-4 text-[var(--color-accent)]" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-fg-muted)]">
            Retrieved for this answer
          </h2>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {sources.length === 0 ? (
            <p className="px-1 py-6 text-center text-[11px] text-[var(--color-fg-subtle)]">
              Ask a question with vault search on to see which notes were used.
            </p>
          ) : (
            <ol className="space-y-2">
              {sources.map((chunk, i) => (
                <RetrievedChunkRow key={chunk.id} chunk={chunk} index={i} />
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
