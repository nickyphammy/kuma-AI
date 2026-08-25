"use client";

import { AlertCircle, CheckCircle2, Download, FolderOpen, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/format";
import type { VaultIndexStatus } from "@/lib/types";

type Props = {
  status: VaultIndexStatus;
  onPullEmbedModel: () => void;
};

/**
 * Explains the vault's current state in plain language.
 *
 * Every not-ready reason gets its own message and, where one exists, its own
 * action. This is where "degrade honestly" is enforced: an unusable vault says
 * exactly what is wrong and what to do, rather than silently behaving as if
 * retrieval simply found nothing.
 */
export function VaultStatusCard({ status, onPullEmbedModel }: Props) {
  if (!status.configured && status.reason === "not-configured") {
    return (
      <Card tone="info" icon={<FolderOpen className="h-4 w-4" />} title="No vault connected">
        <p>Point kumaUI at your Obsidian vault to chat with your notes.</p>
        <p className="mt-2">
          Add this to <code className="kuma-code">.env.local</code> and restart:
        </p>
        <pre className="mt-1.5 overflow-x-auto rounded-md bg-[var(--color-bg)] p-2 font-mono text-[10px] text-[var(--color-fg-muted)]">
          KUMA_VAULT_PATH=/absolute/path/to/vault
        </pre>
        <p className="mt-2 text-[var(--color-fg-subtle)]">
          The vault is opened read-only — kumaUI never edits your notes.
        </p>
      </Card>
    );
  }

  if (status.reason === "unreadable") {
    return (
      <Card tone="danger" icon={<AlertCircle className="h-4 w-4" />} title="Vault unreadable">
        <p>{status.detail}</p>
      </Card>
    );
  }

  if (status.reason === "no-notes") {
    return (
      <Card tone="warning" icon={<Info className="h-4 w-4" />} title="No notes found">
        <p>{status.detail}</p>
        <Path path={status.vaultPath} />
      </Card>
    );
  }

  if (status.reason === "embed-model-missing") {
    return (
      <Card tone="warning" icon={<Download className="h-4 w-4" />} title="Embedding model needed">
        <p>
          Searching your notes needs{" "}
          <code className="kuma-code">{status.embedModel}</code> (~274 MB).
        </p>
        <Button size="sm" className="mt-2" onClick={onPullEmbedModel}>
          <Download className="h-3.5 w-3.5" />
          Pull {status.embedModel}
        </Button>
      </Card>
    );
  }

  if (status.reason === "embed-model-changed" || status.reason === "vault-path-changed") {
    return (
      <Card tone="warning" icon={<AlertCircle className="h-4 w-4" />} title="Index out of date">
        <p>{status.detail}</p>
      </Card>
    );
  }

  if (status.reason === "never-indexed") {
    return (
      <Card tone="info" icon={<Info className="h-4 w-4" />} title="Not indexed yet">
        <p>
          {status.files} note{status.files === 1 ? "" : "s"} found. Index them to start asking
          questions.
        </p>
        <Path path={status.vaultPath} />
      </Card>
    );
  }

  return (
    <Card tone="success" icon={<CheckCircle2 className="h-4 w-4" />} title="Vault ready">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums">
        <dt className="text-[var(--color-fg-subtle)]">notes</dt>
        <dd className="text-right text-[var(--color-fg-muted)]">{status.files}</dd>
        <dt className="text-[var(--color-fg-subtle)]">chunks</dt>
        <dd className="text-right text-[var(--color-fg-muted)]">{status.chunks}</dd>
        <dt className="text-[var(--color-fg-subtle)]">dimensions</dt>
        <dd className="text-right text-[var(--color-fg-muted)]">{status.dims ?? "—"}</dd>
        <dt className="text-[var(--color-fg-subtle)]">indexed</dt>
        <dd className="text-right text-[var(--color-fg-muted)]">
          {status.lastIndexedAt ? formatRelativeTime(status.lastIndexedAt) : "—"}
        </dd>
      </dl>

      {/* Stale is still usable — retrieval works against what was indexed. Say
          so rather than blocking. */}
      {status.staleFiles > 0 && (
        <p className="mt-2 text-[var(--color-warning)]">
          {status.staleFiles} note{status.staleFiles === 1 ? "" : "s"} changed since indexing.
        </p>
      )}
      {status.removedFiles > 0 && (
        <p className="mt-1 text-[var(--color-warning)]">
          {status.removedFiles} indexed note{status.removedFiles === 1 ? "" : "s"} no longer exist.
        </p>
      )}
      <Path path={status.vaultPath} />
    </Card>
  );
}

function Path({ path }: { path: string | null }) {
  if (!path) return null;
  return (
    <p className="mt-2 break-all font-mono text-[10px] text-[var(--color-fg-subtle)]" title={path}>
      {path}
      <span className="ml-1 not-italic">· read-only</span>
    </p>
  );
}

const TONES = {
  info: "border-[var(--color-border)] text-[var(--color-fg-muted)]",
  success: "border-[var(--color-border)] text-[var(--color-fg-muted)]",
  warning: "border-[var(--color-warning)]/40 text-[var(--color-fg-muted)]",
  danger: "border-[var(--color-danger)]/50 text-[var(--color-fg-muted)]",
} as const;

const ICON_TONES = {
  info: "text-[var(--color-fg-subtle)]",
  success: "text-[var(--color-success)]",
  warning: "text-[var(--color-warning)]",
  danger: "text-[var(--color-danger)]",
} as const;

function Card({
  tone,
  icon,
  title,
  children,
}: {
  tone: keyof typeof TONES;
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`rounded-lg border bg-[var(--color-bg)] p-3 text-xs ${TONES[tone]}`}>
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className={ICON_TONES[tone]}>{icon}</span>
        <span className="font-medium text-[var(--color-fg)]">{title}</span>
      </div>
      {children}
    </div>
  );
}
