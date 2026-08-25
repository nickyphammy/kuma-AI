"use client";

import { ExternalLink } from "lucide-react";
import type { VaultChunkRef } from "@/lib/types";

/**
 * One retrieved note in the vault panel.
 *
 * The score is shown because this panel exists for transparency: seeing that a
 * note matched at 84% versus 63% is what makes retrieval behaviour legible, and
 * what makes tuning possible without guessing.
 */
export function RetrievedChunkRow({ chunk, index }: { chunk: VaultChunkRef; index: number }) {
  return (
    <li className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] p-2.5">
      <div className="flex items-baseline gap-1.5">
        <span className="shrink-0 font-mono text-[10px] text-[var(--color-fg-subtle)]">
          [{index + 1}]
        </span>
        <a
          href={chunk.obsidianUri}
          title={`Open ${chunk.relPath} in Obsidian`}
          className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--color-fg)] hover:text-[var(--color-accent)]"
        >
          {chunk.title}
          <ExternalLink className="ml-1 inline h-2.5 w-2.5 align-baseline opacity-60" />
        </a>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--color-fg-subtle)]">
          {(chunk.score * 100).toFixed(0)}%
        </span>
      </div>

      {chunk.heading && (
        <p className="mt-0.5 pl-6 text-[10px] text-[var(--color-fg-subtle)]">› {chunk.heading}</p>
      )}

      <p className="mt-1 pl-6 text-[11px] leading-relaxed text-[var(--color-fg-muted)] line-clamp-2">
        {chunk.snippet}
      </p>
    </li>
  );
}
