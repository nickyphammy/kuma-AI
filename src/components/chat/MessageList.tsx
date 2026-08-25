"use client";

import { useEffect, useRef } from "react";
import { BookOpen, MessageSquareText } from "lucide-react";
import type { UiMessage, VaultIndexStatus } from "@/lib/types";
import { MessageBubble } from "./MessageBubble";

type Props = {
  messages: UiMessage[];
  streaming: boolean;
  modelName: string | null;
  stage: string | null;
  vaultStatus: VaultIndexStatus | null;
  ragEnabled: boolean;
};

const STARTERS = [
  "Explain the KV cache in one paragraph.",
  "Write a TypeScript function that debounces an async call.",
  "What tradeoffs come with Q4 quantization?",
];

/**
 * Starters drawn from notes actually in the index.
 *
 * Generic suggestions give no hint that the vault is connected, and none of them
 * would exercise it. Real titles prove the connection at a glance and show what
 * is in there.
 */
function vaultStarters(titles: string[]): string[] {
  return titles.map((title) => `What is ${title}?`);
}

export function MessageList({
  messages,
  streaming,
  modelName,
  stage,
  vaultStatus,
  ragEnabled,
}: Props) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  // Only auto-scroll when the user is already near the bottom.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onScroll = () => {
      pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (pinnedRef.current) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  if (messages.length === 0) {
    const titles = vaultStatus?.sampleTitles ?? [];
    const vaultActive = ragEnabled && titles.length > 0;
    const starters = vaultActive ? vaultStarters(titles) : STARTERS;

    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--color-bg-subtle)] text-[var(--color-accent)]">
          <MessageSquareText className="h-6 w-6" />
        </div>
        <div>
          <p className="text-sm font-medium text-[var(--color-fg)]">
            {modelName ? `Chatting with ${modelName}` : "Pick a model to get started"}
          </p>
          <p className="mt-1 text-xs text-[var(--color-fg-subtle)]">
            Runs entirely on your machine. Nothing is sent anywhere.
          </p>
        </div>

        {vaultActive && (
          <p className="flex items-center gap-1.5 rounded-full bg-[var(--color-bg-subtle)] px-2.5 py-1 text-[11px] text-[var(--color-fg-muted)]">
            <BookOpen className="h-3 w-3 text-[var(--color-accent)]" />
            Answering from your vault · {vaultStatus?.chunks ?? 0} notes indexed
          </p>
        )}

        <ul className="mt-1 space-y-1 text-xs text-[var(--color-fg-subtle)]">
          {starters.map((s) => (
            <li key={s}>&ldquo;{s}&rdquo;</li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex-1 overflow-y-auto px-4 py-5">
      <div className="mx-auto flex max-w-4xl flex-col gap-5">
        {messages.map((m, i) => (
          <MessageBubble
            key={m.id}
            message={m}
            streaming={streaming && i === messages.length - 1 && m.role === "assistant"}
            stage={stage}
          />
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
