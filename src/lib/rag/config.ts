/**
 * Vault location and retrieval tuning, read from server environment.
 *
 * ## The vault is READ-ONLY
 *
 * kumaUI never writes to, renames, or deletes anything inside the vault.
 * Obsidian owns those files. This module resolves *where* the vault is; the
 * reader in `./vault.ts` is the only code permitted to touch it, and it exposes
 * no write operation.
 *
 * ## The vault root never comes from the browser
 *
 * `KUMA_VAULT_PATH` is server environment only. No route accepts a vault root,
 * an absolute path, or a `..` segment in its body. A browser-settable
 * server-side read path is an arbitrary-file-read primitive; the fact that this
 * app currently binds to 127.0.0.1 is not a defence, because that is one
 * `--hostname 0.0.0.0` away from being false.
 *
 * ## Nothing here throws or touches the filesystem at import time
 *
 * A module-level throw on a missing vault would break `next build` in CI, where
 * no vault exists. `getVaultConfig` returns a reason instead of throwing, so an
 * unconfigured vault renders as an explanation in the UI rather than a crash.
 */
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { VaultError } from "@/lib/errors";

export type VaultConfig =
  | { configured: false; reason: string; rawPath: string | null }
  | { configured: true; root: string; vaultName: string; rawPath: string };

export type RagTuning = {
  embedModel: string;
  topK: number;
  /** Gate on the *best* hit: is this question about the vault at all? */
  minScore: number;
  /** How far below the best hit a supporting note may score and still count. */
  scoreDrop: number;
  contextChars: number;
  numCtx: number;
  embedBatch: number;
  maxFiles: number;
  maxFileBytes: number;
};

/** Read a positive-number env var, falling back when unset or nonsense. */
function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getRagTuning(): RagTuning {
  return {
    embedModel: process.env.KUMA_EMBED_MODEL?.trim() || "nomic-embed-text",
    topK: num("KUMA_RAG_TOP_K", 6),
    // Relevance is decided in two steps, because "is this question about my
    // notes at all?" and "how many notes should I include?" are different
    // questions, and one threshold cannot answer both.
    //
    // `minScore` answers the first, and applies only to the best hit. Measured
    // against a real vault, off-topic questions ("capital of Peru", "bake
    // sourdough") top out around 0.57, while genuine questions score 0.67-0.85.
    // A floor in that gap rejects the off-topic query outright rather than
    // padding the prompt with the four least-irrelevant notes — which is what a
    // low floor does, and it is how a model ends up inventing a connection.
    minScore: num("KUMA_RAG_MIN_SCORE", 0.62),
    // `scoreDrop` answers the second. Once a question is established as
    // on-topic, supporting notes are admitted relative to the best hit rather
    // than against a fixed bar, so a strong match brings its close neighbours
    // and a marginal one does not drag in noise.
    scoreDrop: num("KUMA_RAG_SCORE_DROP", 0.15),
    contextChars: num("KUMA_RAG_CONTEXT_CHARS", 6000),
    // Never leave this to Ollama's default. See the num_ctx gotcha in CLAUDE.md.
    numCtx: num("KUMA_RAG_NUM_CTX", 8192),
    embedBatch: num("KUMA_EMBED_BATCH", 32),
    maxFiles: num("KUMA_VAULT_MAX_FILES", 5000),
    maxFileBytes: num("KUMA_VAULT_MAX_FILE_BYTES", 1_048_576),
  };
}

/** Where the index is written. Gitignored and dockerignored. */
export function getDataDir(): string {
  const raw = process.env.KUMA_DATA_DIR?.trim();
  if (!raw) return path.resolve(process.cwd(), "data");
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
}

let cached: { key: string; value: VaultConfig } | null = null;

/**
 * Resolve and validate the vault path. Never throws — an unusable vault is a
 * state the UI renders, not an exception.
 *
 * The root is `realpath`-resolved so that the traversal guard in
 * `safeVaultPath` compares canonical paths. Without that, a symlinked vault
 * root would make every subsequent prefix check compare against the wrong
 * string.
 */
export async function getVaultConfig(): Promise<VaultConfig> {
  const rawPath = process.env.KUMA_VAULT_PATH?.trim() || null;
  const key = rawPath ?? "";
  if (cached && cached.key === key) return cached.value;

  const value = await resolveVaultConfig(rawPath);
  cached = { key, value };
  return value;
}

/** Drop the memoised config. Used by tests and after a config change. */
export function clearVaultConfigCache(): void {
  cached = null;
}

async function resolveVaultConfig(rawPath: string | null): Promise<VaultConfig> {
  if (!rawPath) {
    return {
      configured: false,
      rawPath: null,
      reason: "KUMA_VAULT_PATH is not set, so vault search is off.",
    };
  }

  if (!path.isAbsolute(rawPath)) {
    return {
      configured: false,
      rawPath,
      reason: `KUMA_VAULT_PATH must be an absolute path. Got "${rawPath}".`,
    };
  }

  let root: string;
  try {
    root = await realpath(rawPath);
  } catch (err) {
    return { configured: false, rawPath, reason: describeFsError(err, rawPath) };
  }

  try {
    const info = await stat(root);
    if (!info.isDirectory()) {
      return {
        configured: false,
        rawPath,
        reason: `${rawPath} is not a directory. Point KUMA_VAULT_PATH at the vault folder itself.`,
      };
    }
  } catch (err) {
    return { configured: false, rawPath, reason: describeFsError(err, rawPath) };
  }

  return {
    configured: true,
    root,
    // The vault name drives obsidian:// links. Under Docker the mount is always
    // /vault, whose basename would send every citation to a vault that does not
    // exist — hence the override.
    vaultName: process.env.KUMA_VAULT_NAME?.trim() || path.basename(root),
    rawPath,
  };
}

/** Turn an fs errno into something a person can act on. */
function describeFsError(err: unknown, target: string): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  switch (code) {
    case "ENOENT":
      return `No such directory: ${target}`;
    case "EACCES":
    case "EPERM":
      return `Permission denied reading ${target}`;
    case "ENOTDIR":
      return `${target} is not a directory`;
    case "ELOOP":
      return `Too many symbolic links resolving ${target}`;
    default:
      return `Cannot read ${target}${code ? ` (${code})` : ""}`;
  }
}

/**
 * Resolve a vault-relative path to an absolute one, refusing anything that
 * escapes the root.
 *
 * `root` must already be canonical (as returned by `getVaultConfig`). Callers
 * pass relative paths that originated from our own filesystem walk; this guard
 * exists so that a future caller passing user-influenced input cannot turn the
 * vault reader into an arbitrary file reader.
 */
export function safeVaultPath(root: string, relPath: string): string {
  if (relPath.includes("\0")) {
    throw new VaultError("Path contains a null byte.", 400);
  }

  const abs = path.resolve(root, relPath);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new VaultError("Refusing to read outside the vault.", 403);
  }
  return abs;
}
