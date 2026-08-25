"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, Library } from "lucide-react";
import { cn } from "@/lib/utils";

type Tab = "resources" | "vault";

type Props = {
  resources: React.ReactNode;
  vault: React.ReactNode;
  /** Rises when new sources arrive, to flag the vault tab without switching. */
  vaultSignal: number;
};

/**
 * The right-hand rail, shared by the resource and vault panels.
 *
 * Tabs rather than a third column: the rail is a fixed 340px, and adding
 * another would squeeze the chat into the narrowest region on screen — backwards
 * for the thing you actually came to use.
 */
export function RightRail({ resources, vault, vaultSignal }: Props) {
  const [tab, setTab] = useState<Tab>("resources");
  const [unseen, setUnseen] = useState(false);

  // Read through a ref so this effect fires on new sources only, not on tab
  // changes — switching tabs should not re-evaluate whether sources are unseen.
  const tabRef = useRef(tab);
  tabRef.current = tab;

  // Flag that new sources arrived, but never steal the tab mid-stream: yanking
  // the panel out from under someone reading it is worse than a dot.
  useEffect(() => {
    if (vaultSignal === 0) return;
    setUnseen(tabRef.current !== "vault");
  }, [vaultSignal]);

  useEffect(() => {
    if (tab === "vault") setUnseen(false);
  }, [tab]);

  return (
    <aside className="flex h-full w-[340px] shrink-0 flex-col border-l border-[var(--color-border)] bg-[var(--color-bg-elevated)]">
      <div
        role="tablist"
        aria-label="Side panel"
        className="flex shrink-0 border-b border-[var(--color-border)]"
      >
        <TabButton
          active={tab === "resources"}
          onClick={() => setTab("resources")}
          icon={<Activity className="h-3.5 w-3.5" />}
          label="Resources"
        />
        <TabButton
          active={tab === "vault"}
          onClick={() => setTab("vault")}
          icon={<Library className="h-3.5 w-3.5" />}
          label="Vault"
          dot={unseen}
        />
      </div>

      {/* Both stay mounted so switching tabs never restarts a poll or drops
          scroll position; only the inactive one is hidden. */}
      <div className={cn("min-h-0 flex-1", tab === "resources" ? "flex flex-col" : "hidden")}>
        {resources}
      </div>
      <div className={cn("min-h-0 flex-1", tab === "vault" ? "flex flex-col" : "hidden")}>
        {vault}
      </div>
    </aside>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
  dot,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  dot?: boolean;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "relative flex flex-1 items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-medium transition-colors",
        active
          ? "border-b-2 border-[var(--color-accent)] text-[var(--color-fg)]"
          : "border-b-2 border-transparent text-[var(--color-fg-subtle)] hover:text-[var(--color-fg-muted)]",
      )}
    >
      {icon}
      {label}
      {dot && !active && (
        <span
          className="absolute right-3 top-2 h-1.5 w-1.5 rounded-full bg-[var(--color-accent)]"
          aria-label="New sources"
        />
      )}
    </button>
  );
}
