export type ChatRole = "system" | "user" | "assistant";

export type ChatMessage = {
  role: ChatRole;
  content: string;
};

/** A model present on disk (from `GET /api/tags`). */
export type InstalledModel = {
  name: string;
  digest: string;
  size: number;
  modifiedAt: string;
  family: string;
  parameterSize: string;
  quantization: string;
};

/** A model currently resident in memory (from `GET /api/ps`). */
export type RunningModel = {
  name: string;
  digest: string;
  family: string;
  parameterSize: string;
  quantization: string;
  /** Total bytes resident across VRAM + RAM. */
  sizeTotal: number;
  /** Bytes resident on the GPU. */
  sizeVram: number;
  /** Bytes resident in system RAM (sizeTotal - sizeVram). */
  sizeCpu: number;
  /** Share of the model on the GPU, 0-100. */
  vramPercent: number;
  expiresAt: string;
  /** Seconds until Ollama auto-evicts the model. */
  expiresInSec: number;
};

export type ChatStats = {
  totalDurationMs: number;
  loadDurationMs: number;
  promptTokens: number;
  evalTokens: number;
  tokensPerSecond: number;
};

export type UiMessage = ChatMessage & {
  id: string;
  model?: string;
  stats?: ChatStats;
  error?: string;
  /** Notes that grounded this answer. Absent on plain (non-RAG) turns. */
  sources?: VaultChunkRef[];
  /** Why the vault was not used, when a RAG turn answered ungrounded. */
  ragNote?: string;
};

/** One line of a `/api/ollama/pull` stream. */
export type PullProgress = {
  status: string;
  digest?: string;
  total?: number;
  completed?: number;
  error?: string;
};

export type DaemonStatus =
  | { state: "checking" }
  | { state: "online"; version: string }
  | { state: "offline"; error: string };

/**
 * Why the vault cannot currently be searched. `null` means it can.
 *
 * Every one of these renders as its own explanation in the UI. A vault that is
 * not ready must never silently degrade into an ungrounded answer that looks
 * grounded.
 */
export type VaultNotReadyReason =
  | "not-configured"
  | "unreadable"
  | "no-notes"
  | "embed-model-missing"
  | "never-indexed"
  | "index-empty"
  | "embed-model-changed"
  | "vault-path-changed";

/** Health of the vault and its index. Served by `GET /api/vault/status`. */
export type VaultIndexStatus = {
  configured: boolean;
  /** Always read-only. Present so the UI can state which vault is attached. */
  vaultPath: string | null;
  vaultName: string | null;
  /** True only when a search would actually work right now. */
  ready: boolean;
  reason: VaultNotReadyReason | null;
  /** Human-readable detail behind `reason`, e.g. a real errno and path. */
  detail: string | null;
  embedModel: string;
  /** `null` when the daemon is unreachable — vault health does not depend on it. */
  embedModelInstalled: boolean | null;
  dims: number | null;
  /** Markdown files found in the vault right now. */
  files: number;
  /** Files the walk deliberately skipped, with reasons. */
  skipped: { relPath: string; reason: string }[];
  /** Chunks currently in the index. 0 until the first index run. */
  chunks: number;
  /** A few real note titles, so the UI can show what is actually indexed. */
  sampleTitles: string[];
  lastIndexedAt: string | null;
  /** Notes whose mtime/size moved since the last index run. */
  staleFiles: number;
  /** Indexed notes no longer present in the vault. */
  removedFiles: number;
  indexing: boolean;
};

/** One retrieved note chunk, as shown in citations and the vault panel. */
export type VaultChunkRef = {
  /** `${relPath}#${ordinal}` */
  id: string;
  relPath: string;
  title: string;
  /** Section heading, or "" when the whole note is one chunk. */
  heading: string;
  snippet: string;
  /** Cosine similarity, 0-1. Comparable across chunks (vectors are unit-length). */
  score: number;
  obsidianUri: string;
};

export type CatalogEntry = {
  /** Full Ollama reference, e.g. "llama3.2:3b". */
  name: string;
  label: string;
  publisher: string;
  /** Approximate download size, human readable. */
  size: string;
  description: string;
  tags: string[];
};
