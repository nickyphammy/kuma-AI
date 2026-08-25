# AGENTS.md

Guidance for Codex and other coding agents working in this repository.

**The full working agreement lives in [`CLAUDE.md`](./CLAUDE.md). Read it before changing anything.**
This file is a pointer, not a second copy — it used to be a full duplicate, and duplicates drift.
Everything below is a summary; `CLAUDE.md` is authoritative where the two ever disagree.

## What this project is

**kumaUI** is a local-first web UI for open-source LLMs served by [Ollama](https://ollama.com).
Everything runs on the user's machine. No cloud model providers, no API keys, no telemetry.

1. **Chat** (V1 — built) — pick a model, pull it if needed, chat with streaming responses, and
   watch/manage hardware usage via an `ollama ps` panel.
2. **Vault RAG** (V2 — in progress) — index a local Obsidian vault with a local embedding model and
   chat grounded in your own notes, with citations back to the source note.

A model arena was previously on the roadmap and has been **removed**. References to it in any doc
are stale.

## The five rules that matter most

- **Local only.** The only backend dependency is the Ollama daemon. Never add a hosted inference
  provider, analytics SDK, or auth service.
- **Build slowly.** One vertical slice at a time, in the order set by
  [`IMPLEMENTATION_CHECKLIST.md`](./IMPLEMENTATION_CHECKLIST.md). Update the checklist in the same
  change.
- **Server proxies Ollama.** The browser never talks to `:11434`. `lib/ollama.ts` is server-only.
- **Stream everything long-running.** Never buffer a full generation before rendering.
- **Degrade honestly.** Say plainly when Ollama is down, when the vault is unconfigured, or when
  nothing was retrieved. Never let an ungrounded answer look grounded.

## Before you touch vault/RAG code

Read the **"Retrieval gotchas (V2)"** section of `CLAUDE.md`. Most of the failures documented there
are completely silent — wrong `num_ctx`, missing embedding task prefixes, mixed vector spaces, a
frontmatter parser that eats note bodies, and a relevance floor so low that off-topic questions
retrieve noise. None of them throw; they just quietly make the feature worse.

The vault is **read-only**. `src/lib/rag/vault.ts` imports only `readdir`, `readFile` and `stat` —
no write function is in scope. Keep it that way.

## Definition of done

`npm run build` + `lint` + `typecheck` pass · tested against a real running Ollama daemon · tested
with Ollama **stopped** · vault paths tested unset/wrong/unreadable · the checklist box ticked ·
`PROJECT_SPECS.md` updated if the architecture or API surface changed.
