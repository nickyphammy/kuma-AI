# kumaUI — Project Specification

**Version:** 2.0 (V1 shipped, V2 vault RAG specified)
**Owner:** nick
**Last updated:** 2026-08-24

---

## 1. Overview

kumaUI is a local-first web interface for open-source large language models served by
[Ollama](https://ollama.com). It runs entirely on the user's machine: the browser talks to a
Next.js server on `localhost:3000`, which proxies to the Ollama daemon on `127.0.0.1:11434`.
No model weights, prompts, or responses leave the machine.

### Goals

| # | Goal |
|---|------|
| G1 | Chat with any locally-installed open-source model through a clean streaming UI |
| G2 | Discover and pull new open-source models from inside the app, with live download progress |
| G3 | See exactly what hardware the loaded models are consuming (the `ollama ps` view) |
| G4 | Reclaim resources on demand — unload a model from memory, or delete it from disk |
| G5 | *(V2)* Chat grounded in your own Obsidian vault, with citations back to the source note |

### Non-goals

- Hosted/cloud model providers (OpenAI, Anthropic, Bedrock). Local only.
- Multi-user accounts, auth, or deployment to a server.
- Fine-tuning, training, or LoRA management.
- Mobile-first layout. Desktop browser is the target.
- Writing to the vault. kumaUI reads notes; Obsidian owns them.
- A model arena. This was on the roadmap through v1.0 of this spec and has been **removed**.

---

## 2. Architecture

### 2.1 System diagram

```mermaid
graph TB
    subgraph browser["Browser — localhost:3000"]
        UI["kumaUI React app"]
        CHAT["Chat panel<br/>streaming messages"]
        SEL["Model dropdown<br/>installed + pullable"]
        RES["Resource panel<br/>ollama ps, unload, delete"]
        VP["Vault panel<br/>index status, retrieved chunks"]
        UI --- CHAT
        UI --- SEL
        UI --- RES
        UI --- VP
    end

    subgraph next["Next.js server — same machine"]
        API["/api/ollama/* · /api/vault/*<br/>route handlers"]
        CLIENT["lib/ollama.ts<br/>typed server client"]
        CAT["lib/catalog.ts<br/>curated model list"]
        RAG["lib/rag/*<br/>walk · chunk · embed · search"]
        API --> CLIENT
        API --> CAT
        API --> RAG
        RAG --> CLIENT
    end

    subgraph vault["Obsidian vault — read-only"]
        MD[("*.md notes<br/>KUMA_VAULT_PATH")]
    end

    subgraph store["Local index"]
        IDX[("data/vault-index.json<br/>data/vault-index.bin")]
    end

    subgraph ollama["Ollama daemon — 127.0.0.1:11434"]
        SRV["HTTP API"]
        RUNNER["llama.cpp runners"]
        DISK[("~/.ollama/models<br/>weight blobs")]
        SRV --> RUNNER
        SRV --> DISK
        RUNNER --> HW
    end

    subgraph hw["Hardware"]
        HW["GPU VRAM / system RAM / CPU"]
    end

    CHAT -->|"POST /api/ollama/chat<br/>NDJSON stream"| API
    SEL -->|"GET /tags · POST /pull"| API
    RES -->|"GET /ps · POST /unload · POST /delete"| API
    VP -->|"GET /vault/status · POST /vault/index"| API
    CLIENT -->|"HTTP · 127.0.0.1:11434"| SRV
    RAG -->|"read-only"| MD
    RAG <-->|"load · persist"| IDX
```

The vault and the index are the only new trust boundaries, and both stay on the machine. Note text
reaches exactly one network destination: the local Ollama daemon.

### 2.2 Request flow — streaming chat

```mermaid
sequenceDiagram
    participant U as User
    participant C as ChatPanel (client)
    participant A as /api/ollama/chat
    participant O as Ollama daemon
    participant M as Model runner

    U->>C: types prompt, hits Enter
    C->>C: append user message, add empty assistant message
    C->>A: POST { model, messages }
    A->>O: POST /api/chat { stream: true }
    O->>M: load model if cold (first token is slow)
    loop per token
        M-->>O: token
        O-->>A: NDJSON line { message.content, done:false }
        A-->>C: passthrough line
        C->>C: append delta to assistant message
    end
    O-->>A: { done:true, eval_count, eval_duration, ... }
    A-->>C: final line
    C->>C: render tok/s + total duration footer
```

### 2.3 Resource lifecycle

```mermaid
stateDiagram-v2
    [*] --> NotInstalled
    NotInstalled --> Installed: pull (downloads GB to disk)
    Installed --> Loaded: first chat request (loads into VRAM/RAM)
    Loaded --> Installed: unload — POST /api/generate keep_alive 0
    Loaded --> Installed: idle timeout — default 5 min
    Installed --> NotInstalled: delete — DELETE /api/delete
    Loaded --> [*]: Ollama daemon stops

    note right of Loaded
        Consuming hardware.
        Shown in the resource panel.
    end note
    note right of Installed
        On disk, zero memory cost.
    end note
```

### 2.4 Component tree

```mermaid
graph LR
    P["app/page.tsx"] --> H["Header<br/>daemon status pill"]
    P --> CP["ChatPanel"]
    P --> RR["RightRail<br/>Resources | Vault tabs"]

    CP --> MS["ModelSelect"]
    CP --> RT["RAG toggle"]
    CP --> ML["MessageList"]
    CP --> CI["ChatInput"]
    MS --> PD["PullModelDialog"]
    ML --> MB["MessageBubble"]
    MB --> MSR["MessageSources<br/>collapsible, N sources"]

    RR --> RP["ResourcePanel"]
    RR --> VP["VaultPanel"]
    RP --> RMR["RunningModelRow ×N"]
    RP --> IML["InstalledModelRow ×N"]
    VP --> VSC["VaultStatusCard"]
    VP --> RCR["RetrievedChunkRow ×N"]

    CP -.-> UC["useChat(model, { rag })"]
    MS -.-> UM["useModels"]
    RP -.-> UP["useOllamaPs — 3s poll"]
    VP -.-> UVI["useVaultIndex"]
```

### 2.5 Request flow — a RAG turn

```mermaid
sequenceDiagram
    participant U as User
    participant C as useChat (rag)
    participant R as /api/vault/chat
    participant S as VectorStore (memory)
    participant O as Ollama

    U->>C: question
    C->>R: POST { model, messages, rag: true }
    R-->>C: {"t":"status","stage":"embedding-query"}
    R->>O: POST /api/embed (search_query: …)
    O-->>R: 768-dim vector
    R->>S: dot-product top-k, minScore, maxPerNote
    S-->>R: ranked chunks
    R-->>C: {"t":"sources", chunks:[…]}
    Note over C: sidebar + collapsible fill<br/>BEFORE the first token
    R->>O: POST /api/chat (system+CONTEXT, num_ctx)
    loop per token
        O-->>R: {"message":{"content":"…"}}
        R-->>C: {"t":"token","v":"…"}
    end
    O-->>R: {"done":true, …counters}
    R-->>C: {"t":"done","stats":{…}}
```

Retrieval completes fully before generation begins, so `sources` is always the line before the
first token. There is no mid-stream splicing and no ordering ambiguity.

---

## 3. API surface

All handlers live under `src/app/api/ollama/`. All are `runtime = "nodejs"`,
`dynamic = "force-dynamic"`.

| Route | Method | Upstream Ollama call | Response | Notes |
|---|---|---|---|---|
| `/api/ollama/version` | GET | `GET /api/version` | `{ ok, version }` | Health probe. `ok:false` when daemon is down. |
| `/api/ollama/tags` | GET | `GET /api/tags` | `{ models: InstalledModel[] }` | Installed models, sorted by name. |
| `/api/ollama/ps` | GET | `GET /api/ps` | `{ models: RunningModel[] }` | Adds derived `sizeCpu`, `vramPercent`, `expiresInSec`. |
| `/api/ollama/pull` | POST | `POST /api/pull` | NDJSON stream | Body `{ model }`. Streams `{ status, completed, total }`. |
| `/api/ollama/chat` | POST | `POST /api/chat` | NDJSON stream | Body `{ model, messages, options? }`. Abortable. |
| `/api/ollama/unload` | POST | `POST /api/generate` `keep_alive:0` | `{ ok }` | Frees memory, keeps weights on disk. |
| `/api/ollama/delete` | POST | `DELETE /api/delete` | `{ ok }` | Destructive. UI confirms first. |
| `/api/vault/status` | GET | `GET /api/tags` (for the embed model only) | `VaultIndexStatus` | **Always 200.** "Not configured" is a valid answer to a health probe. |
| `/api/vault/index` | POST | `POST /api/embed` (batched) | NDJSON stream | Body `{ force? }`. 409 if a run is in flight, 400 if unconfigured. Abortable, resumable. |
| `/api/vault/search` | POST | `POST /api/embed` | `RetrievalResult` | Retrieval preview for tuning. No generation. |
| `/api/vault/chat` | POST | `POST /api/embed` then `POST /api/chat` | NDJSON stream | Body `{ model, messages, options?, rag? }`. Emits `sources` before the first token. |

### 3.1 Core types

```ts
type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

type InstalledModel = {
  name: string;            // "llama3.2:3b"
  digest: string;
  size: number;            // bytes on disk
  modifiedAt: string;      // ISO
  family: string;          // "llama"
  parameterSize: string;   // "3.2B"
  quantization: string;    // "Q4_K_M"
};

type RunningModel = InstalledModel & {
  sizeTotal: number;       // bytes resident
  sizeVram: number;        // bytes on GPU
  sizeCpu: number;         // sizeTotal - sizeVram
  vramPercent: number;     // 0-100
  expiresAt: string;       // ISO, auto-eviction time
  expiresInSec: number;
};

type ChatStats = {
  totalDurationMs: number;
  loadDurationMs: number;
  promptTokens: number;
  evalTokens: number;
  tokensPerSecond: number;
};
```

Retrieval types (V2):

```ts
/** One retrieved chunk, as shown in the sidebar and the per-message source list. */
type VaultChunkRef = {
  id: string;              // "Concepts/Brier Score.md#1"
  relPath: string;         // POSIX separators, stable index key
  title: string;           // "Brier Score"
  heading: string;         // "Key points" — "" at document root
  snippet: string;
  score: number;           // 0-1 cosine, comparable because vectors are unit-normalised
  obsidianUri: string;     // obsidian://open?vault=…&file=… (URI-encoded)
};

type UiMessage = ChatMessage & {
  id: string;
  model?: string;
  stats?: ChatStats;
  error?: string;
  sources?: VaultChunkRef[];   // V2, optional — absent on plain chat turns
  ragNote?: string;            // "answered without the vault, and here is why"
};

type VaultIndexStatus = {
  configured: boolean;
  vaultPath: string | null;
  vaultName: string | null;
  ready: boolean;
  reason: null | "not-configured" | "index-empty" | "embed-model-changed" | "vault-path-changed";
  embedModel: string;
  embedModelInstalled: boolean | null;   // null when the daemon is unreachable
  dims: number | null;
  files: number;
  chunks: number;
  lastIndexedAt: string | null;
  staleFiles: number;
  removedFiles: number;
  indexing: boolean;
};

type IndexEvent =
  | { t: "start";  totalFiles: number; changed: number; unchanged: number; removed: number; model: string }
  | { t: "file";   relPath: string; title: string; chunks: number; done: number; total: number }
  | { t: "done";   files: number; chunks: number; embedded: number; skipped: number; removed: number; durationMs: number }
  | { t: "error";  message: string };

type RagChatEvent =
  | { t: "status";  stage: "embedding-query" | "searching" | "generating" }
  | { t: "sources"; chunks: VaultChunkRef[]; reason: string | null; retrievalMs: number; contextChars: number }
  | { t: "token";   v: string }
  | { t: "done";    stats: ChatStats }
  | { t: "error";   message: string };
```

Note that `RunningModel` is a standalone type in the code, **not** `InstalledModel & {…}` — it
carries no `size` or `modifiedAt`. The intersection shown above is illustrative of the fields, not
of the declaration.

### 3.2 Streaming contract

All streaming routes emit newline-delimited JSON as `application/x-ndjson`, with
`Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`. Clients parse with the shared
`readNdjson<T>` generator in `lib/ndjson.ts`, which keeps a partial-line buffer across chunks and
skips malformed lines.

There are **two line protocols**, and which one a route uses is part of its contract:

| Protocol | Routes | Shape |
|---|---|---|
| **Byte passthrough** | `/api/ollama/chat`, `/api/ollama/pull` | Upstream Ollama lines, unmodified, plus one optional trailing `{"error": "…"}` if the upstream dies mid-stream. The upstream shape *is* the client contract, so there is nothing to translate. |
| **Tagged union** | `/api/vault/index`, `/api/vault/chat` | Every line carries a `t` discriminator. These routes emit events of our own (`sources`, `status`, per-file progress) that have no upstream equivalent. |

Rules for the tagged protocol:

- Clients **switch on `t` and ignore unknown values.** Adding a line type is therefore never a
  breaking change.
- Field names are short (`t`, `v`) because they repeat on every token line.
- `stats` is already converted to `ChatStats` server-side, so Ollama's raw nanosecond field names
  never reach the browser.
- Line-mapped re-encoding still flushes per line. The "never buffer a full generation" rule is about
  latency, not about byte identity, and it is satisfied.

Errors *before* a stream opens are ordinary JSON with a real HTTP status. Errors *after* it opens
are a final line — `{"error": …}` for passthrough routes, `{"t":"error", "message": …}` for tagged
ones. Client-initiated aborts emit nothing; there is nothing to report.

---

## 4. V1 — Chat + resource management (shipped)

### 4.1 Screen layout

```
┌───────────────────────────────────────────────────────────────────────────┐
│  kumaUI                                    ● ollama 0.x.x connected       │
├──────────────────────────────────────────┬────────────────────────────────┤
│  ┌────────────────────────────────────┐  │  RESOURCES                     │
│  │ Model: [ llama3.2:3b        ▾ ]    │  │  ┌──────────────────────────┐  │
│  │        ...installed models          │  │  │ llama3.2:3b              │  │
│  │        ─────────────────────        │  │  │ 3.4 GB · 100% GPU        │  │
│  │        + Pull a new model...        │  │  │ evicts in 4m 12s         │  │
│  └────────────────────────────────────┘  │  │ [Unload]                 │  │
│                                           │  └──────────────────────────┘  │
│   ┌── user ─────────────────────────┐    │  Total resident: 3.4 GB        │
│   │ explain KV cache in one para    │    │                                │
│   └─────────────────────────────────┘    │  INSTALLED (5)                 │
│   ┌── assistant ────────────────────┐    │  llama3.2:3b   2.0 GB [Delete] │
│   │ The KV cache stores...▊         │    │  qwen2.5:7b    4.7 GB [Delete] │
│   └─────────────────────────────────┘    │  phi4:14b      9.1 GB [Delete] │
│   42 tok/s · 1.8s · 210 tokens           │                                │
│                                           │  auto-refresh every 3s         │
│  ┌────────────────────────────────────┐  │                                │
│  │ Message llama3.2:3b...    [Send]   │  │                                │
│  └────────────────────────────────────┘  │                                │
└──────────────────────────────────────────┴────────────────────────────────┘
```

### 4.2 Feature detail

**F1 — Model dropdown.** Lists installed models (name, parameter size, quantization, disk size).
A trailing "Pull a new model…" item opens the pull dialog. Selection persists in component state
for the session. If zero models are installed, the dropdown shows an empty state pointing at the
pull dialog.

**F2 — Pull dialog.** Two ways in: pick from a curated catalog of open-source models
(`lib/catalog.ts` — Llama, Qwen, Gemma, Mistral, Phi, DeepSeek-R1, and coder variants, each with
size and a one-line description), or type any `name:tag` manually. Shows a live progress bar
driven by `completed/total`, the current status string, and MB/s. Refreshes the installed list on
completion. Cancellable via `AbortController`.

**F3 — Streaming chat.** Messages render as they arrive. A stop button aborts mid-generation and
keeps the partial response. On completion, a footer shows tokens/sec, total duration, and token
counts. Conversation history is sent in full each turn (V1 keeps it in memory only — a page
refresh clears it). A "New chat" button resets.

**F4 — Resource panel.** Polls `/api/ollama/ps` every 3 seconds. Per running model: total resident
bytes, the GPU/CPU split as a bar (`size_vram` vs remainder), and a countdown to auto-eviction.
`[Unload]` frees memory immediately. Below it, every installed model with its disk size and a
`[Delete]` button behind a confirmation. A footer totals resident memory across all loaded models.

**F5 — Daemon status.** A header pill polls `/api/ollama/version`. When the daemon is unreachable,
the whole app switches to an offline state with the literal `ollama serve` command to run.

### 4.3 Out of scope for V1

Conversation persistence, system prompts, temperature/sampling controls, markdown rendering,
image/vision input, multi-conversation sidebar, and everything vault-related.

---

## 5. V2 — Vault RAG (specified)

Point kumaUI at a local Obsidian vault, index it with a local embedding model, and answer questions
grounded in those notes with citations back to the source.

```mermaid
graph LR
    V[("Obsidian vault<br/>*.md, read-only")] --> W["Walk<br/>skip dotfolders + symlinks"]
    W --> H{"Changed?<br/>mtime → size → sha256"}
    H -->|no| SKIP["Skip"]
    H -->|yes| CH["Chunk<br/>header-aware + breadcrumb"]
    CH --> EM["Embed<br/>batched /api/embed"]
    EM --> ST[("VectorStore<br/>unit-normalised Float32")]
    ST --> PER[("data/vault-index.json + .bin")]

    Q["Question"] --> QE["Embed query"]
    QE --> SR["Dot-product top-k"]
    ST --> SR
    SR --> CTX["CONTEXT block<br/>numbered [1]…[n]"]
    CTX --> GEN["Chat with num_ctx set"]
    GEN --> ANS["Answer + sources"]
```

### 5.1 Decisions already made

- **No new dependencies.** ~300 chunks × 768 dims is ≈0.9 MB, and a brute-force dot product over
  that runs in ~200 µs. `sqlite-vec` has no musl prebuild and breaks the `node:22-alpine` image;
  `hnswlib-node` compiles from source and is years stale; `vectra` pulls `openai` and gRPC
  transitively, which violates the local-only principle even unused; `@lancedb/lancedb` is an
  Arrow-backed columnar store weighing tens of MB to hold under one. Markdown is parsed by hand —
  `unified`/`remark` is fifteen packages to split on `^##`, and a YAML frontmatter library would
  need the same line-1 guard described below to avoid corrupting notes.
- **The `VectorStore` interface is the swap point.** If the corpus grows ~100×, replacing the
  in-memory implementation is one file. Do not pre-optimise before then.
- **Vault path from server environment only.** `KUMA_VAULT_PATH`, absolute, `realpath`-resolved,
  never accepted from a request body. See §9.
- **Manual, incremental re-index.** Not live watching: macOS Docker bind mounts do not reliably
  deliver filesystem events, so a watcher would be quietly unreliable exactly where it is hardest
  to notice.
- **Read-only.** kumaUI never writes to the vault. In Docker this is enforced with a `:ro` bind, so
  it is a kernel guarantee rather than a convention.

### 5.2 Chunking rules

Derived from the reference vault (116 notes, 192–401 words each, 973 wikilinks, zero tags):

| Rule | Why |
|---|---|
| `---` is frontmatter **only on line 1** | 0/116 notes have real frontmatter; 106 use `---` as a rule above a `Related:`/`Source:` footer. A naive splitter deletes most note bodies. |
| Track fence state while scanning | Inside a ``` block, `#` is not a heading and `---` is not a rule. |
| Strip the trailing `Related:`/`Source:` footer | Near-identical across 106 notes; embedding it drags every vector toward one centroid. Keep its wikilinks as graph metadata. |
| **A note under ~2800 chars stays whole** | Atomic notes are one idea each, and retrieve far better intact: a question about the concept should surface the whole note, not whichever heading matched. Splitting only pays off once sections are genuinely separable. On the reference vault this yields exactly one chunk per note. |
| Larger notes split on `^#{1,6} `, target 400–1200 chars | Merge sections under 250 chars forward (across sibling headings, dropping the breadcrumb to the shared ancestor); overlap ~150 chars at a word boundary when hard-splitting prose; never split inside a fence. |
| Prepend a `Title › H2 › H3` breadcrumb to `embedText` only | A bare bullet list under `## Key points` is meaningless in isolation. Display text never shows the breadcrumb twice. |
| Flatten `[[Target\|Alias]]` to its display text | Keeps the semantic token, drops the bracket noise. Raw targets are retained as metadata. |
| Chunk id is `` `${relPath}#${ordinal}` `` | Readable, stable, and makes per-file deletion a prefix operation. |

Expected output: one chunk per note for a typical atomic-note vault (116 notes → 116 chunks on the
reference vault, 1070–2276 chars each), rising only for notes past the whole-note ceiling.

### 5.3 Retrieval parameters

| Parameter | Default | Note |
|---|---|---|
| `topK` | 6 | Chunks admitted to the prompt. |
| `minScore` | 0.35 | Cosine floor. nomic-embed similarities cluster in 0.5–0.8, so this mostly guards the empty-index and gibberish-query cases. Tune against real questions. |
| `maxPerNote` | 2 | Stops one long note monopolising the context budget. |
| `contextChars` | 6000 | ≈1500 tokens. |
| `num_ctx` | 8192 | **Always sent explicitly.** See §9. |
| `embedBatch` | 32 | Chunks per `/api/embed` request; the main indexing-speed lever. |

Vectors are unit-normalised at insert, so search is a dot product and scores are directly
comparable. The index header records the embedding model and dimension; **any mismatch discards the
index rather than mixing vector spaces.**

Known limitation, accepted for V2: retrieval uses only the latest user message, so a follow-up like
"what about the second one?" retrieves poorly. History-aware query rewriting is V5.

### 5.4 Citation UX

Two surfaces, both fed by the same `sources` line:

- **Per message** — a native `<details>` "Sources (N)" above the existing stats footer, listing
  `[n]`, note title, heading, score, and a snippet. Each entry links to `obsidian://open?…`, and
  always renders the relative path as text so the citation stays useful if Obsidian is not installed.
- **In the right rail** — a Vault tab showing the chunks retrieved for the current turn, for
  transparency while tuning. An accent dot marks new sources; focus is never stolen mid-stream.

`[n]` numbering is 1-based and identical across the prompt, the sidebar, and the collapsible list.

**Retrieval is on by default whenever the vault is ready.** Connecting a vault is itself the opt-in;
requiring a click every session is friction with no benefit. The enabled state is *derived* from
readiness plus a session-scoped opt-out, so an unusable vault can never appear enabled and no effect
is needed to correct it.

Consequently the "nothing matched" case is **silent**. With retrieval always on it would fire on
every ordinary question, and a message that appears on nearly every turn stops being read — while
the empty sources list already carries the same information. Genuine faults (vault not indexed,
retrieval failed, vault unreachable) still announce themselves.

### 5.5 Degraded behaviour

Every one of these is an explicit state with its own message, never a silent fallback:

| Condition | Behaviour |
|---|---|
| Vault path unset, missing, not a directory, or unreadable | RAG toggle disabled; the real errno and path shown; a copy-pasteable env snippet when unset. |
| Embedding model not installed | Prompt to pull it, opening the existing pull dialog. Match `name` **and** `name:latest`. |
| Index empty or stale | Answer proceeds with an explicit `ragNote` explaining the vault was not used, or was used at its last-indexed state. |
| Nothing scores above `minScore` | `reason: "no-match"`, answered from general knowledge, and said so. |
| Query embedding fails mid-turn | Proceed ungrounded. A failed retrieval must never eat the question. |
| Ollama dies or the user aborts mid-index | The partial index is already flushed; the next run resumes incrementally. |
| Index directory unwritable | Warn, keep running memory-only. |

## 6. Later phases

**V3 — Markdown rendering.** Its own phase, immediately after V2, because RAG answers *are* lists,
inline code, and `[n]` citations and they read badly through `whitespace-pre-wrap`. Kept out of V2
so that three runtime dependencies and a second verification pass do not ride along with an already
large slice.

**V4 — Chat quality of life.** System prompts, sampling controls, conversation persistence, a
multi-chat sidebar, regenerate/edit, export to markdown with citations. *Persistence is now an open
decision:* it previously rode on the arena's SQLite store, which no longer exists. V2's file-based
`data/` store is a standing precedent for solving it without a native dependency.

**V5 — Retrieval quality.** Link-graph expansion (1-hop neighbours of top hits, score-penalised —
the chunk metadata is already populated, so this costs no re-index), hybrid BM25 fused by reciprocal
rank, history-aware query rewriting, per-conversation folder scoping, per-turn context pinning, and
optional live file watching. Treat the first two as *likely necessary* rather than polish: many
short atomic notes with heavy topical overlap are a hard case for dense-only retrieval.

**V6 — Benchmark suites.** Save prompt sets, run a whole suite across N models unattended, export
results to CSV, track regressions across model versions.

**V7 — Deeper hardware telemetry.** Sampled VRAM/RAM/CPU over time as a sparkline, per-model
load-time history, warnings when a model won't fit in available VRAM before you pull it.

---

## 7. Tech stack

| Layer | Choice | Rationale |
|---|---|---|
| Framework | Next.js 15 (App Router) | One process for UI + API proxy; first-class streaming |
| Language | TypeScript (strict) | Typed Ollama contracts catch shape drift |
| Styling | Tailwind CSS v4 | CSS-first config, no JS config file |
| Components | shadcn-style on Radix | Accessible primitives, code lives in-repo |
| Icons | lucide-react | Matches shadcn conventions |
| State | React hooks | No global store until it's justified |
| Inference | Ollama HTTP API | Local, no keys, handles model lifecycle |
| Embeddings | `nomic-embed-text` via `POST /api/embed` | Local, 768-dim, ~274 MB, already in the pull catalog |
| Retrieval (V2) | In-memory cosine over `Float32Array`, persisted to `data/` | At ~300 chunks a vector database is two orders of magnitude more machinery than the job needs. `VectorStore` is the swap point if the corpus grows ~100×. |
| Markdown parsing | Hand-written, no library | The vault's `---`-as-footer convention needs a custom guard anyway; a parser would add 15 packages and still need it |

## 8. Configuration

| Variable | Default | Purpose |
|---|---|---|
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Where the daemon lives |
| `OLLAMA_TIMEOUT_MS` | `600000` | Ceiling for a pull or long generation |
| `KUMA_VAULT_PATH` | *(unset)* | Absolute path to the Obsidian vault. Unset cleanly disables RAG. |
| `KUMA_VAULT_NAME` | `basename(path)` | Vault name for `obsidian://` links. **Required under Docker**, where the mount path is `/vault`. |
| `KUMA_EMBED_MODEL` | `nomic-embed-text` | Embedding model. Changing it invalidates the index. |
| `KUMA_DATA_DIR` | `./data` | Where the index lives. Gitignored and dockerignored. |
| `KUMA_RAG_TOP_K` | `6` | Max chunks admitted to the prompt |
| `KUMA_RAG_MIN_SCORE` | `0.35` | Cosine floor for a chunk to count as a match |
| `KUMA_RAG_CONTEXT_CHARS` | `6000` | Character budget for the context block (≈1500 tokens) |
| `KUMA_RAG_NUM_CTX` | `8192` | `options.num_ctx` on RAG turns. Never leave this to the default. |
| `KUMA_EMBED_BATCH` | `32` | Chunks per `/api/embed` request |
| `KUMA_VAULT_MAX_FILES` | `5000` | Walk guard — turns a mistyped path into an error, not an OOM |
| `KUMA_VAULT_MAX_FILE_BYTES` | `1048576` | Per-file size guard |

Under Docker the container path is always `/vault`; the host side is a separate variable,
`KUMA_VAULT_HOST_PATH`, bound read-only. One name for both meanings guarantees a confusing bug.

## 9. Risks

| Risk | Mitigation |
|---|---|
| Ollama not running → app looks broken | Explicit offline state with the exact fix command |
| Large pulls fill the disk | Show model size before pulling; surface disk size per installed model |
| Model spills to CPU and crawls | GPU/CPU split is visible per model in the resource panel |
| Deleting a model by accident | Confirmation dialog; unload is the prominent action, delete is secondary |
| **Context silently truncated by `num_ctx`** | Ollama defaults to 4096 regardless of the model's trained context and truncates from the left, dropping the system message and context block first — with no error. RAG turns always set `num_ctx` explicitly; `promptTokens` stays visible in the stats footer. |
| Index built with one embedding model, queried with another | Model and dimension recorded in the index header; any mismatch discards the index and forces a rebuild. Cosine across two vector spaces is meaningless and fails silently. |
| Vault path becomes an arbitrary-file-read primitive | Path comes from server environment only, never a request body. Canonicalised traversal guard, symlinks skipped, read-only access, file-count and size caps. No in-app path editor. |
| An answer looks grounded when nothing was retrieved | The `sources` line is always sent, with an explicit `reason` when empty, and the message carries a visible note. Never claim grounding that did not happen. |
| Missing embedding task prefixes | `nomic-embed-text` is asymmetric; omitting `search_document:`/`search_query:` degrades retrieval quietly rather than failing. Centralised in one module so it cannot be forgotten per call site. |
| Prompt injection from note content | Low stakes on a personal vault, but context is delimited and the system message instructs the model to treat it as reference data, not instructions. |
