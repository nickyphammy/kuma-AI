/**
 * Vault and index health.
 *
 * Returns **200 even when everything is broken**, following the precedent set by
 * `/api/ollama/version`: "your vault is not configured" is a valid answer to a
 * health probe, not a server error. Only a genuine crash yields a 500.
 *
 * The vault is opened read-only. This route counts files; it never modifies one.
 */
import { NextResponse } from "next/server";
import { errorResponse } from "../../_shared";
import { getRagTuning, getVaultConfig } from "@/lib/rag/config";
import { listVaultFiles } from "@/lib/rag/vault";
import { getStore } from "@/lib/rag/store";
import { isIndexing } from "@/lib/rag/indexer";
import { listInstalled } from "@/lib/ollama";
import type { VaultIndexStatus, VaultNotReadyReason } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const tuning = getRagTuning();
    const config = await getVaultConfig();

    // Deliberately independent of the vault: the daemon being down should not
    // change what we can say about the notes on disk, and vice versa.
    const embedModelInstalled = await checkEmbedModel(tuning.embedModel);

    if (!config.configured) {
      // "You have not set a path" and "the path you set is wrong" need different
      // UI: the first gets a setup snippet, the second gets the error to fix.
      return NextResponse.json(
        base(tuning.embedModel, embedModelInstalled, {
          reason: config.rawPath === null ? "not-configured" : "unreadable",
          detail: config.reason,
        }),
      );
    }

    let files = 0;
    let skipped: { relPath: string; reason: string }[] = [];
    try {
      const scan = await listVaultFiles(config.root, tuning);
      files = scan.files.length;
      skipped = scan.skipped;
    } catch (err) {
      return NextResponse.json(
        base(tuning.embedModel, embedModelInstalled, {
          configured: true,
          vaultPath: config.root,
          vaultName: config.vaultName,
          reason: "unreadable",
          detail: err instanceof Error ? err.message : "Could not read the vault.",
        }),
      );
    }

    const store = await getStore();
    const stats = store.stats();

    // Staleness is a per-file mtime/size comparison — no reads, no embeddings.
    let staleFiles = 0;
    let removedFiles = 0;
    if (stats.chunks > 0) {
      const scan = await listVaultFiles(config.root, tuning);
      const present = new Set<string>();
      for (const file of scan.files) {
        present.add(file.relPath);
        const entry = store.getFile(file.relPath);
        if (!entry || entry.mtimeMs !== file.mtimeMs || entry.size !== file.size) staleFiles++;
      }
      removedFiles = store.allFiles().filter((f) => !present.has(f.relPath)).length;
    }

    const { ready, reason, detail } = assess({
      files,
      chunks: stats.chunks,
      embedModelInstalled,
      embedModel: tuning.embedModel,
      indexedModel: stats.embedModel,
      indexedRoot: stats.vaultRoot,
      vaultRoot: config.root,
      staleFiles,
    });

    return NextResponse.json(
      base(tuning.embedModel, embedModelInstalled, {
        configured: true,
        vaultPath: config.root,
        vaultName: config.vaultName,
        ready,
        reason,
        detail,
        dims: stats.dims,
        files,
        skipped,
        chunks: stats.chunks,
        sampleTitles: store.sampleTitles(3),
        lastIndexedAt: stats.updatedAt,
        staleFiles,
        removedFiles,
        indexing: isIndexing(),
      }),
    );
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Is the embedding model present? `null` when the daemon is unreachable, so the
 * UI can distinguish "not installed" from "cannot tell".
 *
 * `ollama pull nomic-embed-text` installs it as `nomic-embed-text:latest`, so
 * both forms must match or the UI nags for a model that is already there.
 */
async function checkEmbedModel(embedModel: string): Promise<boolean | null> {
  try {
    const installed = await listInstalled();
    const wanted = embedModel.includes(":") ? embedModel : `${embedModel}:latest`;
    return installed.some((m) => m.name === embedModel || m.name === wanted);
  } catch {
    return null;
  }
}

/**
 * Decide whether a search would actually work right now, and if not, why.
 *
 * `ready` gates the RAG toggle. A stale index is still ready — retrieval works
 * against what was indexed last — but the UI says how many notes have moved on.
 */
function assess(input: {
  files: number;
  chunks: number;
  embedModelInstalled: boolean | null;
  embedModel: string;
  indexedModel: string | null;
  indexedRoot: string | null;
  vaultRoot: string;
  staleFiles: number;
}): { ready: boolean; reason: VaultNotReadyReason | null; detail: string | null } {
  const no = (reason: VaultNotReadyReason, detail: string) => ({ ready: false, reason, detail });

  if (input.files === 0) {
    return no("no-notes", "No markdown files found in this vault.");
  }

  // Checked before readiness: vectors from a different model or vault describe a
  // different space, so the index must be rebuilt rather than queried.
  if (input.chunks > 0 && input.indexedModel && input.indexedModel !== input.embedModel) {
    return no(
      "embed-model-changed",
      `Index was built with ${input.indexedModel}, now set to ${input.embedModel}. Re-index to rebuild.`,
    );
  }
  if (input.chunks > 0 && input.indexedRoot && input.indexedRoot !== input.vaultRoot) {
    return no("vault-path-changed", "The vault path changed since indexing. Re-index to rebuild.");
  }

  if (input.embedModelInstalled === false) {
    return no("embed-model-missing", `Pull ${input.embedModel} to enable vault search.`);
  }
  if (input.chunks === 0) {
    return no("never-indexed", "The vault has not been indexed yet.");
  }

  return {
    ready: true,
    reason: null,
    detail:
      input.staleFiles > 0
        ? `${input.staleFiles} note${input.staleFiles === 1 ? "" : "s"} changed since the last index.`
        : null,
  };
}

function base(
  embedModel: string,
  embedModelInstalled: boolean | null,
  overrides: Partial<VaultIndexStatus> = {},
): VaultIndexStatus {
  return {
    configured: false,
    vaultPath: null,
    vaultName: null,
    ready: false,
    reason: null,
    detail: null,
    embedModel,
    embedModelInstalled,
    dims: null,
    files: 0,
    skipped: [],
    chunks: 0,
    sampleTitles: [],
    lastIndexedAt: null,
    staleFiles: 0,
    removedFiles: 0,
    indexing: false,
    ...overrides,
  };
}
