"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { useDaemonStatus } from "@/hooks/useDaemonStatus";
import { useModels } from "@/hooks/useModels";
import { useChat } from "@/hooks/useChat";
import { useVaultIndex } from "@/hooks/useVaultIndex";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { ResourcePanel } from "@/components/resources/ResourcePanel";
import { RightRail } from "@/components/RightRail";
import { VaultPanel } from "@/components/vault/VaultPanel";
import { PullModelDialog } from "@/components/models/PullModelDialog";
import { OfflineState } from "@/components/OfflineState";

export default function Home() {
  const { status, check } = useDaemonStatus();
  const { models, refresh: refreshModels } = useModels();
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [pullOpen, setPullOpen] = useState(false);
  // Tracks an explicit "no thanks", not the feature state. Connecting a vault is
  // itself the opt-in, so readiness drives the default and this only overrides it.
  const [ragOptOut, setRagOptOut] = useState(false);

  const online = status.state === "online";
  const vault = useVaultIndex(online);

  // Derived rather than stored: an unready vault can never be enabled, so there
  // is no state to fall out of sync and no effect needed to correct it.
  const vaultReady = vault.status?.ready === true;
  const ragEnabled = vaultReady && !ragOptOut;

  const { messages, streaming, stage, lastSources, send, stop, reset } = useChat(selectedModel, {
    rag: ragEnabled,
  });

  // Auto-select the first installed model, and drop a selection that disappeared.
  useEffect(() => {
    if (models.length === 0) {
      setSelectedModel(null);
      return;
    }
    setSelectedModel((current) =>
      current && models.some((m) => m.name === current) ? current : models[0].name,
    );
  }, [models]);

  // Re-read the model list as soon as the daemon comes back.
  useEffect(() => {
    if (online) void refreshModels();
  }, [online, refreshModels]);

  /** Why the vault toggle is disabled, phrased for a tooltip. */
  const ragAvailability = useMemo(() => {
    if (!vault.status) return { available: false, reason: "Checking your vault…" };
    if (!vault.status.ready) {
      return {
        available: false,
        reason: vault.status.detail ?? "Vault search is not available yet.",
      };
    }
    return { available: true };
  }, [vault.status]);

  const handlePulled = useCallback(() => {
    void refreshModels();
    // The pulled model may be the embedding model the vault was waiting on.
    void vault.refresh();
  }, [refreshModels, vault]);

  return (
    <main className="flex h-full flex-col">
      <header className="flex shrink-0 items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-2.5">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-semibold tracking-tight text-[var(--color-fg)]">
            kuma<span className="text-[var(--color-accent)]">UI</span>
          </span>
          <span className="text-[11px] text-[var(--color-fg-subtle)]">local models, local data</span>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <span
            className={cn(
              "h-2 w-2 rounded-full",
              status.state === "online" && "bg-[var(--color-success)]",
              status.state === "offline" && "bg-[var(--color-danger)]",
              status.state === "checking" && "bg-[var(--color-warning)] animate-pulse",
            )}
            aria-hidden
          />
          <span className="text-[var(--color-fg-muted)]">
            {status.state === "online"
              ? `ollama ${status.version}`
              : status.state === "checking"
                ? "connecting…"
                : "disconnected"}
          </span>
        </div>
      </header>

      {status.state === "offline" ? (
        <OfflineState error={status.error} onRetry={() => void check()} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <ChatPanel
            models={models}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            onRequestPull={() => setPullOpen(true)}
            onRefreshModels={() => void refreshModels()}
            messages={messages}
            streaming={streaming}
            onSend={send}
            onStop={stop}
            onReset={reset}
            daemonOnline={online}
            ragEnabled={ragEnabled}
            onToggleRag={(next) => setRagOptOut(!next)}
            ragAvailability={ragAvailability}
            stage={stage}
            vaultStatus={vault.status}
          />
          <RightRail
            vaultSignal={lastSources.length}
            resources={
              <ResourcePanel
                installed={models}
                onModelsChanged={() => void refreshModels()}
                enabled={online}
              />
            }
            vault={
              <VaultPanel
                status={vault.status}
                indexing={vault.indexing}
                progress={vault.progress}
                error={vault.error}
                onReindex={(force) => void vault.reindex(force)}
                onCancel={vault.cancel}
                onPullEmbedModel={() => setPullOpen(true)}
                sources={lastSources}
              />
            }
          />
        </div>
      )}

      <PullModelDialog
        open={pullOpen}
        onOpenChange={setPullOpen}
        installedNames={models.map((m) => m.name)}
        onPulled={handlePulled}
      />
    </main>
  );
}
