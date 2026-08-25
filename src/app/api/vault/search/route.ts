/**
 * Retrieval preview — what *would* be pulled for a query, without generating.
 *
 * Not used by the chat path. It exists so the vault panel can show retrieval and
 * so `minScore` can be tuned against real questions without burning a full
 * generation per attempt.
 */
import { NextResponse } from "next/server";
import { errorResponse, readJsonBody } from "../../_shared";
import { KumaError } from "@/lib/errors";
import { retrieve } from "@/lib/rag/retrieve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);

    const query = body.query;
    if (typeof query !== "string" || query.trim() === "") {
      throw new KumaError("`query` is required and must be a non-empty string.", 400);
    }

    const topK = typeof body.topK === "number" && body.topK > 0 ? body.topK : undefined;
    const minScore = typeof body.minScore === "number" ? body.minScore : undefined;
    const scoreDrop = typeof body.scoreDrop === "number" ? body.scoreDrop : undefined;

    const result = await retrieve(query, {
      topK,
      minScore,
      scoreDrop,
      signal: request.signal,
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
