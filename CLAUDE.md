# [CLAUDE.md](http://CLAUDE.md)

Guidance for Claude Code when working in this repository.

## What this project is

**kumaUI** is a local-first web UI for open-source LLMs served by [Ollama](https://ollama.com).
Everything runs on the user's machine. No cloud model providers, no API keys, no telemetry.

Two headline capabilities, built in phases:

1. **Chat** (V1 — built) — pick a model from a dropdown, pull it if it isn't installed, chat with
  streaming responses, and watch/manage hardware usage via an `ollama ps` panel.
2. **Vault RAG** (V2 — in progress) — point kumaUI at a local Obsidian vault, index it with a local
  embedding model, and chat grounded in your own notes with citations back to the source note.

The model arena was on this roadmap and has been **removed**. If you find a reference to it in any
doc, it is stale — delete it rather than reviving it.

## Core principles

- **Local only.** The only backend dependency is the Ollama daemon at `http://127.0.0.1:11434`.
Never add a hosted inference provider, analytics SDK, or auth service.
- **Build slowly.** Ship one vertical slice at a time. Do not start V2 work while V1 items in
`IMPLEMENTATION_CHECKLIST.md` are unchecked. Update the checklist as part of the same change.
- **Server proxies Ollama.** The browser never talks to `:11434` directly. All calls go through
`src/app/api/ollama/*` route handlers. This avoids CORS/`OLLAMA_ORIGINS` config and keeps a
single place to add timeouts, error shaping, and (later) request logging.
- **Stream everything long-running.** Chat and model pulls stream NDJSON from Ollama and are
re-streamed to the browser. Never buffer a full generation before rendering.
- **Degrade honestly.** If Ollama is not running, say so plainly in the UI with the command to
fix it. Never fake a response or silently swallow a fetch error. This extends to retrieval: if
nothing was retrieved, the answer says so. Never let an ungrounded answer look grounded.
- **Your notes stay yours.** The vault is opened read-only. Its path comes from server environment
only — never from a request body. The index lives in gitignored `data/` and never leaves the
machine. No note text is ever sent anywhere except the local Ollama daemon.



## Commands

```bash
npm install          # install deps
npm run dev          # dev server on http://localhost:3000
npm run build        # production build (also the typecheck gate)
npm start            # serve the production build
npm run lint         # eslint
npm run typecheck    # tsc --noEmit
docker compose up --build   # production UI in Docker; Ollama still on the host
```

Ollama must be running separately:

```bash
ollama serve         # or just launch the Ollama app
ollama pull llama3.2:3b
ollama pull nomic-embed-text   # embedding model for vault RAG (~274 MB)
ollama ps            # what the resource panel mirrors
```



## Architecture map

```
src/
  app/
    layout.tsx                     root layout, fonts, dark theme
    page.tsx                       single-screen shell: chat + right rail
    api/
      _shared.ts                   errorResponse, readJsonBody, ndjsonResponse
      ollama/
        _shared.ts                 readModelBody, passthroughStream (+ re-exports)
        version/route.ts           GET   health check for the daemon
        tags/route.ts              GET   installed models  -> /api/tags
        ps/route.ts                GET   loaded models     -> /api/ps
        pull/route.ts              POST  stream a model download -> /api/pull
        chat/route.ts              POST  stream a chat completion -> /api/chat
        unload/route.ts            POST  evict from memory -> /api/generate keep_alive:0
        delete/route.ts            POST  remove from disk  -> DELETE /api/delete
      vault/                       (V2)
        status/route.ts            GET   vault + index health; always 200
        index/route.ts             POST  stream an incremental re-index
        search/route.ts            POST  retrieval preview, no generation
        chat/route.ts              POST  stream a RAG answer with sources
  components/
    RightRail.tsx                  two-tab rail: Resources | Vault
    chat/                          ChatPanel, MessageList, MessageBubble, ChatInput,
                                   MessageSources
    models/                        ModelSelect, PullModelDialog
    resources/                     ResourcePanel, RunningModelRow, ConfirmDeleteDialog
    vault/                         VaultPanel, VaultStatusCard, RetrievedChunkRow
    ui/                            shadcn-style primitives
                                   (badge, button, dialog, progress, select)
  hooks/
    useModels.ts                   installed models + refresh
    useOllamaPs.ts                 polls /api/ollama/ps every 3s
    useDaemonStatus.ts             daemon health for the header pill
    useChat.ts                     message state + streaming fetch (plain and RAG)
    useVaultIndex.ts               vault status + streaming re-index progress
  lib/
    ollama.ts                      server-side Ollama client + typed responses
    errors.ts                      KumaError base; OllamaError / VaultError / RagError
    ndjson.ts                      readNdjson<T> generator + readErrorMessage
    stats.ts                       buildChatStats (shared client/server)
    catalog.ts                     curated list of pullable open-source models
    format.ts                      bytes / duration / tok-per-sec formatters
    types.ts                       shared types
    rag/                           (V2)
      config.ts                    vault path + tuning from env; path safety
      vault.ts                     filesystem walk, file hashing, obsidian:// URIs
      chunk.ts                     markdown parsing, header-aware chunking
      embedPrefix.ts               per-model document/query task prefixes
      store.ts                     VectorStore interface + in-memory impl + persistence
      indexer.ts                   incremental index run, streamed as events
      retrieve.ts                  query embedding + top-k search
      prompt.ts                    context block + RAG system message
data/                              index files; gitignored, never committed
docs/
  Architecture/                    interactive architecture + request-flow diagram
                                   (self-contained; open index.html in a browser)
```

Keep this map honest. If you add or move a file, update it in the same change.

## Conventions

- **TypeScript strict.** No `any` in committed code; use `unknown` + a narrowing guard.
- **Server-only Ollama access.** `lib/ollama.ts` must never be imported into a `"use client"`
file. Client code calls `/api/ollama/*` with `fetch`.
- **Route handlers** live at `src/app/api/<domain>/<verb>/route.ts` (`ollama`, `vault`), export
named HTTP methods, and set `export const runtime = "nodejs"` and
`export const dynamic = "force-dynamic"`. Streaming routes add `export const maxDuration = 3600`.
- **Streaming responses** are NDJSON: one JSON object per line, `\n`-delimited, served as
`application/x-ndjson` with `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`.
Clients parse with `readNdjson<T>` from `lib/ndjson.ts` — do not hand-roll a second reader.
- **Two line protocols, deliberately.** Routes that just relay Ollama (`/api/ollama/chat`,
`/api/ollama/pull`) pass the upstream bytes through unchanged, because the upstream shape *is*
the client contract. Routes that add events of our own (`/api/vault/index`, `/api/vault/chat`)
emit a **tagged union**: every line carries a `t` discriminator (`"start"`, `"file"`, `"status"`,
`"sources"`, `"token"`, `"done"`, `"error"`). Clients switch on `t` and **ignore unknown values**,
so new line types are non-breaking.
- **Vault paths come from server environment only.** No route accepts a vault root, an absolute
path, or a `..` segment from the browser. A browser-settable server-side read path is an
arbitrary-file-read primitive; that it is currently bound to `127.0.0.1` is not a defence.
- **Errors** are returned as `{ error: string }` with a real HTTP status. UI surfaces the string.
- **Styling**: Tailwind v4 (CSS-first config in `globals.css`, no `tailwind.config.ts`).
Design tokens are CSS variables under `@theme`. Use `cn()` from `lib/utils.ts` to merge classes.
- **Components** are function declarations, props typed inline or via a local `Props` type.
Client components carry `"use client"` at the top; everything else stays a server component.
- **No state library.** React state + hooks only until it genuinely hurts.



## Model naming

Ollama identifies models as `name:tag` (e.g. `llama3.2:3b`, `qwen2.5-coder:7b`). Always keep the
tag. `llama3.2` and `llama3.2:3b` are different strings to the API even when they resolve to the
same digest — dedupe on `digest`, display `name`.

## Gotchas

- `ollama ps` returns `size` (total) and `size_vram` (GPU portion). CPU/RAM portion is
`size - size_vram`. A model with `size_vram === 0` is running fully on CPU and will be slow.
- **Unload ≠ delete.** Unload (`keep_alive: 0`) frees RAM/VRAM but keeps the weights on disk;
the model reloads on next use. Delete removes the blob from disk and requires a re-pull.
The UI must make this distinction obvious and confirm before delete.
- `expires_at` in `/api/ps` is when Ollama will auto-evict (default 5 min idle).
- Pull progress lines have `total`/`completed` only during layer downloads; other lines are
status-only (`"verifying sha256 digest"`). Guard before dividing.
- Next.js buffers responses unless you return a `ReadableStream` and avoid `await res.text()`.
Pass the upstream `res.body` through directly **where the upstream shape is the client contract**.
Where we add our own events, read line-by-line with `readNdjson` and re-emit via `ndjsonResponse`
— that still flushes per line, so the "never buffer a full generation" rule holds.
- Ollama may be at a non-default host. Read it from `OLLAMA_HOST` env with a
`http://127.0.0.1:11434` fallback. Prefer `127.0.0.1` over `localhost` — Node 18+ resolves
`localhost` to IPv6 `::1` first, which Ollama may not be listening on.



### Retrieval gotchas (V2)

- `num_ctx` **defaults to 4096 regardless of the model's trained context length.** `llama3.2:3b`
advertises 128k; Ollama still gives it 4096 unless told otherwise. Add ~1500 tokens of retrieved
context plus a system message plus growing history and you cross 4096 by turn two or three — at
which point Ollama **silently truncates from the left**, dropping the system message and the whole
context block first. The symptom is "the model stopped using my notes," with no error anywhere.
RAG turns must always send `options.num_ctx` explicitly. Watch `promptTokens` in the stats footer.
- **Embeddings use** `/api/embed` **(plural).** `/api/embeddings` (singular) is deprecated, takes
`prompt: string`, and returns `{ embedding }`. The current endpoint takes `input: string | string[]`
and returns `{ embeddings }` — **always an array of arrays**, even for a single input. Batching
many inputs per request is the main indexing-speed lever.
- `nomic-embed-text` **is asymmetric.** Indexed chunks need a `search_document:`  prefix and queries
need `search_query:` . Omitting them is not a crash — it is a quiet, across-the-board retrieval
degradation that is nearly impossible to attribute after the fact.
- `ollama pull nomic-embed-text` **installs it as** `nomic-embed-text:latest`**.** Match both forms when
checking whether the embedding model is present, or the UI nags for a model that is already there.
- **In markdown,** `---` **is frontmatter only on line 1.** In this project's reference vault, 0 of 116
notes have real YAML frontmatter and 106 use `---` as a horizontal rule above a
`Related:` / `Source:` footer. A naive "split on `---`" parser deletes the body of most notes.
Strip that footer from embedded text (it is near-identical boilerplate that drags every note's
vector toward one centroid) but keep its wikilinks as graph metadata.
- **One similarity threshold cannot do two jobs.** "Is this question about the vault at all?"
  and "how many notes should I include?" are separate questions. Gate the *best* hit on an
  absolute floor, then admit supporting notes *relative* to it. A single low floor is what makes
  an off-topic question retrieve the four least-irrelevant notes and invites the model to invent a
  connection between them. Calibrate the floor against real off-topic questions, not by intuition
  — the numbers are vault-specific.
- **Atomic notes retrieve better whole than sliced.** If a note is small enough to embed in one
  piece, keep it in one piece: a question about a concept should surface the entire note, not
  whichever heading happened to match. Split only when a note is too large to embed well.
- **Never mix vectors from two embedding models.** Record the model and dimension in the index
header and discard the index on mismatch. Cosine scores across two vector spaces are meaningless,
and the failure is silent and plausible-looking — the worst kind.



## Definition of done for any change

1. `npm run build` passes (plus `npm run lint` and `npm run typecheck`).
2. Tested against a real running Ollama daemon, not mocks.
3. Tested with Ollama **stopped** — the UI shows the offline state instead of crashing.
4. For vault work: tested with the vault path unset, wrong, and unreadable — each one shows a real
  error, not a crash and not a silent fallback.
5. The relevant box in `IMPLEMENTATION_CHECKLIST.md` is checked.
6. `PROJECT_SPECS.md` updated if the architecture or API surface changed, and the architecture map
  above updated if files moved.

