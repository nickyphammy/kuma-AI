/**
 * Helpers shared by every API domain (`ollama`, `vault`).
 *
 * Domain-specific helpers stay in that domain's own `_shared.ts`.
 */
import { NextResponse } from "next/server";
import { KumaError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Turn any thrown value into a uniform `{ error }` JSON response. */
export function errorResponse(err: unknown): NextResponse {
  if (err instanceof KumaError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  const message = err instanceof Error ? err.message : "Unexpected server error.";
  return NextResponse.json({ error: message }, { status: 500 });
}

/** Parse a JSON request body, rejecting anything that is not a JSON object. */
export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new KumaError("Request body must be JSON.", 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new KumaError("Request body must be a JSON object.", 400);
  }
  return body as Record<string, unknown>;
}

/**
 * Stream an async iterable of objects as NDJSON, one JSON object per line.
 *
 * This is the counterpart to `passthroughStream`: use that when the upstream
 * Ollama shape *is* the client contract, and this when the route emits events of
 * its own (per-file index progress, retrieved sources) that have no upstream
 * equivalent. Each object is enqueued as it is yielded, so per-line flushing —
 * and therefore per-token latency — is preserved.
 */
export function ndjsonResponse(source: AsyncIterable<unknown>): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of source) {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Stream interrupted.";
        // Ignore client-initiated aborts — nothing to report.
        if (!/abort/i.test(message)) {
          controller.enqueue(encoder.encode(`${JSON.stringify({ t: "error", message })}\n`));
        }
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
