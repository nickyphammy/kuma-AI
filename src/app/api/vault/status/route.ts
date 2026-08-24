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

    const { reason, detail } = notReadyReason(files, embedModelInstalled, tuning.embedModel);

    return NextResponse.json(
      base(tuning.embedModel, embedModelInstalled, {
        configured: true,
        vaultPath: config.root,
        vaultName: config.vaultName,
        files,
        skipped,
        reason,
        detail,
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
 * Nothing is indexed yet in this slice, so readiness stops at "could we index?".
 * The index-backed reasons (`index-empty`, `embed-model-changed`) join once the
 * store lands.
 */
function notReadyReason(
  files: number,
  embedModelInstalled: boolean | null,
  embedModel: string,
): { reason: VaultNotReadyReason | null; detail: string | null } {
  if (files === 0) {
    return { reason: "no-notes", detail: "No markdown files found in this vault." };
  }
  if (embedModelInstalled === false) {
    return {
      reason: "embed-model-missing",
      detail: `Pull ${embedModel} to enable vault search.`,
    };
  }
  return {
    reason: "never-indexed",
    detail: "The vault has not been indexed yet.",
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
    // Indexing does not exist yet, so nothing can be ready. This flips once the
    // vector store lands; until then the UI shows "not indexed", never a false
    // claim that answers are grounded.
    ready: false,
    reason: null,
    detail: null,
    embedModel,
    embedModelInstalled,
    dims: null,
    files: 0,
    skipped: [],
    chunks: 0,
    lastIndexedAt: null,
    indexing: false,
    ...overrides,
  };
}
