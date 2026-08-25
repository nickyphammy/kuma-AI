"use client";

import { ChevronRight, ExternalLink } from "lucide-react";
import type { VaultChunkRef } from "@/lib/types";

/**
 * The notes that grounded one answer.
 *
 * A native `<details>` rather than a custom disclosure: keyboard support, screen
 * reader semantics and open/close state all come for free, with no dependency.
 *
 * Each source keeps its resolved title next to its `[n]`. That is what lets a
 * reader make sense of a citation in an older message even after that context
 * has rolled out of the model's prompt.
 */
export function MessageSources({ sources }: { sources: VaultChunkRef[] }) {
  if (sources.length === 0) return null;

  return (
    <details className="group mt-2">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-[11px] text-[var(--color-fg-subtle)] transition-colors hover:text-[var(--color-fg-muted)]">
        <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
        {sources.length} source{sources.length === 1 ? "" : "s"} from your vault
      </summary>

      <ol className="mt-1.5 space-y-1.5 border-l border-[var(--color-border)] pl-3">
        {sources.map((source, i) => (
          <li key={source.id} className="text-[11px] leading-relaxed">
            <div className="flex items-baseline gap-1.5">
              <span className="shrink-0 font-mono text-[var(--color-fg-subtle)]">[{i + 1}]</span>
              <a
                href={source.obsidianUri}
                className="font-medium text-[var(--color-fg-muted)] hover:text-[var(--color-accent)]"
                title={`Open ${source.relPath} in Obsidian`}
              >
                {source.title}
                {source.heading ? (
                  <span className="text-[var(--color-fg-subtle)]"> › {source.heading}</span>
                ) : null}
                <ExternalLink className="ml-1 inline h-2.5 w-2.5 align-baseline" />
              </a>
              <span className="ml-auto shrink-0 font-mono text-[10px] text-[var(--color-fg-subtle)]">
                {(source.score * 100).toFixed(0)}%
              </span>
            </div>
            {/* The path is always shown as text, so the citation stays useful
                even where the obsidian:// link cannot resolve. */}
            <p className="mt-0.5 font-mono text-[10px] text-[var(--color-fg-subtle)]">
              {source.relPath}
            </p>
          </li>
        ))}
      </ol>
    </details>
  );
}
