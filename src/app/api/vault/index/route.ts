/**
 * Stream an incremental index run.
 *
 * Reads the vault, writes only to `KUMA_DATA_DIR`.
 *
 * Errors *before* the stream opens are ordinary JSON with a real status (409 if
 * a run is already in flight, 400 if the vault is unconfigured). Once the stream
 * is open the status is already sent, so failures become a trailing
 * `{"t":"error"}` line instead.
 */
import { ndjsonResponse, errorResponse, readJsonBody } from "../../_shared";
import { runIndex } from "@/lib/rag/indexer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 3600;

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request).catch(() => ({}) as Record<string, unknown>);
    const force = body.force === true;

    // runIndex throws before yielding if a run is already in progress, so this
    // surfaces as a 409 rather than a stream that immediately errors.
    const events = runIndex({ force, signal: request.signal });
    const first = await events.next();

    async function* replay() {
      if (!first.done) yield first.value;
      yield* events;
    }

    return ndjsonResponse(replay());
  } catch (err) {
    return errorResponse(err);
  }
}
