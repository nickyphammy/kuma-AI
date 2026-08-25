# kumaUI

A local-first chat UI for open-source LLMs, powered by [Ollama](https://ollama.com).
Everything — models, prompts, responses — stays on your machine.

**V1 (current):** streaming chat, a dropdown of installed models, a catalog to pull new ones, and
a live `ollama ps` panel showing exactly what's eating your VRAM/RAM, with unload and delete.

**V2 (in progress):** point kumaUI at your Obsidian vault and chat grounded in your own notes,
with citations that open the source note back in Obsidian.

## Setup

**1. Install and start Ollama**

```bash
# macOS
brew install ollama
ollama serve          # or launch the Ollama desktop app
```

**2. Install and run kumaUI**

```bash
npm install
npm run dev
```

Open http://localhost:3000.

**Or run the UI in Docker** (Ollama still stays on the host so Mac GPU works):

```bash
docker compose up --build
```

The container binds only `127.0.0.1:3000`. On Linux, if it cannot reach Ollama, start the daemon with `OLLAMA_HOST=0.0.0.0:11434 ollama serve`.

To use your vault from the container, set the **host** path separately — inside the container the
mount is always `/vault`:

```bash
KUMA_VAULT_HOST_PATH="/Users/you/Obsidian Vault/my-vault" \
KUMA_VAULT_NAME=my-vault \
docker compose up --build
```

`KUMA_VAULT_NAME` is required here: the container path's basename is `vault`, so without it every
citation link would target a vault that doesn't exist. The vault is bound read-only, and the index
persists in a named `kuma-data` volume so it survives `docker compose down`. If you bind-mount a
host `./data` directory instead, Docker won't chown it for you — run `chown -R 1001:1001 ./data`
first, or the container can't write the index.

**3. Pull your first model**

Use the model dropdown → "Pull a new model…" and grab `llama3.2:3b` (~2 GB). Or from the terminal:

```bash
ollama pull llama3.2:3b
```

## Using it

- **Model dropdown** — every installed model with its parameter count, quantization, and disk size.
- **Pull dialog** — a curated catalog (Llama, Qwen, Gemma, Mistral, Phi, DeepSeek-R1, coder
  variants) with live download progress, plus a field for any `name:tag` you want.
- **Chat** — tokens stream in; the stop button halts generation and keeps the partial output.
  Each response footers with tok/s, duration, and token counts.
- **Resource panel** — mirrors `ollama ps` every 3 seconds. Shows resident memory, the GPU/RAM
  split (a fully-CPU model gets flagged, since it'll be slow), and a countdown to auto-eviction.
  - **Unload** frees memory now; the weights stay on disk and reload on next use.
  - **Delete** removes the weights from disk and needs a re-pull. Confirmed before it runs.

Chat history is in-memory only — a refresh clears it. That's deliberate for now; conversation
persistence lands in V4.

## Chat with your Obsidian vault (V2)

Retrieval is off until you point kumaUI at a vault. Nothing is required to run the app without it.

**1. Pull an embedding model** (~274 MB) — from the pull dialog, or:

```bash
ollama pull nomic-embed-text
```

**2. Point at your vault.** Copy `.env.example` to `.env.local` and set an absolute path:

```bash
KUMA_VAULT_PATH=/Users/you/Obsidian Vault/my-vault
```

Restart the dev server — the path is read at boot.

**3. Index it.** Open the **Vault** tab in the right rail and hit **Re-index**. Progress streams per
file. A vault of ~120 notes takes roughly 10-25 seconds on CPU the first time.

**4. Ask a question about your notes.** Vault search turns on by itself once the index exists —
connecting a vault is the opt-in. The **Vault** button in the chat header turns it off for the
session if you want a plain answer.

What to expect:

- **Citations.** Each answer carries a collapsible `Sources (N)` list — note title, matched heading,
  score, and a snippet. Clicking one opens that note in Obsidian.
- **The Vault tab** shows exactly which chunks were retrieved for the current turn, so you can see
  what the model was actually working from.
- **Honest grounding.** The sources list is the signal that your notes were used; no list means they
  weren't. If something is actually wrong — vault not indexed, retrieval failed — the answer says so
  explicitly rather than quietly pretending.
- **Re-indexing is manual and incremental.** Only notes whose content actually changed get
  re-embedded — touching a file or checking out a branch costs nothing.
- **Your notes never leave the machine.** The vault is opened read-only, the index lives in
  gitignored `data/`, and note text goes to exactly one place: your local Ollama daemon.

## Configuration

Copy `.env.example` to `.env.local` if Ollama isn't at the default address.

| Variable | Default | Purpose |
|---|---|---|
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Where the daemon lives |
| `OLLAMA_TIMEOUT_MS` | `600000` | Ceiling for a pull or long generation |
| `KUMA_VAULT_PATH` | *(unset)* | Absolute path to your vault. Unset = retrieval off. |
| `KUMA_VAULT_NAME` | basename of the path | Vault name for `obsidian://` links |
| `KUMA_EMBED_MODEL` | `nomic-embed-text` | Changing it invalidates the index |
| `KUMA_DATA_DIR` | `./data` | Where the index is written |
| `KUMA_RAG_TOP_K` | `6` | Chunks admitted to the prompt |
| `KUMA_RAG_MIN_SCORE` | `0.62` | Relevance floor for the *best* hit — below it, nothing matched |
| `KUMA_RAG_SCORE_DROP` | `0.15` | How far below the best hit a supporting note may score |
| `KUMA_RAG_CONTEXT_CHARS` | `6000` | Context budget, ≈1500 tokens |
| `KUMA_RAG_NUM_CTX` | `8192` | Context window on RAG turns — don't leave this to Ollama's 4096 default |
| `KUMA_EMBED_BATCH` | `32` | Chunks per embedding request |
| `KUMA_VAULT_MAX_FILES` | `5000` | Walk guard |
| `KUMA_VAULT_MAX_FILE_BYTES` | `1048576` | Per-file size guard |

See `.env.example` for the reasoning behind each retrieval default.

## Scripts

```bash
npm run dev        # dev server
npm run build      # production build (doubles as the typecheck gate)
npm start          # serve the build
npm run lint       # eslint
npm run typecheck  # tsc --noEmit
```

## CI/CD (GitHub Actions)

Pushes and pull requests run [`.github/workflows/ci.yml`](./.github/workflows/ci.yml):

1. **CI** — `npm ci`, lint, typecheck, `next build`
2. **Image** — `docker build` on every run
3. **CD** — on push to `main`, the image is published to GitHub Container Registry (`ghcr.io/<owner>/<repo>:latest`)

No cloud host is deployed. This app is local-first; the container is the release artifact. After the first successful `main` run, make the GHCR package public if you want others to pull it: GitHub → Packages → `kuma-ai` → Package settings → Change visibility.

## Project docs

- [`PROJECT_SPECS.md`](./PROJECT_SPECS.md) — architecture diagrams, API surface, roadmap
- [`IMPLEMENTATION_CHECKLIST.md`](./IMPLEMENTATION_CHECKLIST.md) — phase-by-phase build order
- [`CLAUDE.md`](./CLAUDE.md) — conventions and gotchas for AI-assisted work

## Stack

Next.js 15 (App Router) · TypeScript strict · Tailwind v4 · Radix primitives · Ollama HTTP API.
No cloud providers, no API keys, no telemetry.
