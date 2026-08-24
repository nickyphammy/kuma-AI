# Architecture

Interactive architecture diagram for kumaUI.

```bash
open docs/Architecture/index.html   # macOS — or just open the file in any browser
```

It is a single self-contained HTML file: no build step, no dependencies, works offline.

## What it shows

- **Four color-coded layers**, left to right: Browser (blue) → Next.js API routes (violet) →
  server lib (amber) → local machine (green: the Ollama daemon, and for V2 the Obsidian vault
  and the `data/` index).
- **Five request flows** selectable in the header — Chat, Pull model, Monitor & manage, and the
  planned V2 flows Index vault and RAG chat. Selecting one animates and numbers the path and
  explains each step in the sidebar.
- **Click any box** for what it does, where it lives in `src/`, and the gotchas that apply to it.
- Drag to pan, scroll to zoom.

Dashed boxes are the **V2 vault-RAG surface** from `PROJECT_SPECS.md` / `CLAUDE.md` — planned,
not yet present in the codebase.

## Keeping it honest

The diagram is hand-maintained data at the top of `index.html` (`NODES`, `EDGES`, `FLOWS`).
If you add, move, or ship a file that appears here — in particular when V2 vault code lands —
update the diagram in the same change, the same way the architecture map in `CLAUDE.md` is kept
honest. Flipping a planned node to built is deleting its `planned: true`.
