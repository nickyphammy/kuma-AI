import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Local-origin guard for every `/api/*` route.
 *
 * kumaUI is a local-first app with no auth: whoever can reach the port can drive
 * the daemon. That makes two browser-side attacks worth closing at the edge:
 *
 *  - **DNS rebinding.** A page the user is browsing can rebind its own domain to
 *    this machine's IP and then talk to the app as if same-origin — reading the
 *    installed-model list or chat output. The defence is a `Host` allowlist: the
 *    rebound request still carries `Host: <attacker-domain>`, which is rejected.
 *
 *  - **Drive-by cross-origin state change (CSRF).** A cross-origin `fetch` with a
 *    "simple" `Content-Type: text/plain` body reaches a route with no CORS
 *    preflight, and `request.json()` parses it regardless — firing destructive
 *    side effects (delete weights, unload, pull) even though the response is not
 *    readable. Browsers attach an `Origin` header to every such request, so an
 *    `Origin` allowlist rejects it.
 *
 * Non-browser local clients (curl, scripts) send no `Origin` and a loopback
 * `Host`, so they are unaffected. Deliberate LAN/remote exposure is opt-in via
 * `KUMA_ALLOWED_HOSTS` (comma-separated hostnames).
 */

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

function allowedHosts(): Set<string> {
  const set = new Set(LOOPBACK_HOSTS);
  const extra = process.env.KUMA_ALLOWED_HOSTS;
  if (extra) {
    for (const raw of extra.split(",")) {
      const host = hostnameOf(raw);
      if (host) set.add(host);
    }
  }
  return set;
}

/** Extract a lowercase hostname from a bare `host:port` or a full origin URL. */
function hostnameOf(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = trimmed.includes("://") ? new URL(trimmed) : new URL(`http://${trimmed}`);
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function forbidden(reason: string): NextResponse {
  return NextResponse.json(
    { error: `Request rejected: untrusted ${reason}. kumaUI only serves local requests.` },
    { status: 403 },
  );
}

export function middleware(request: NextRequest): NextResponse {
  const allowed = allowedHosts();

  const host = hostnameOf(request.headers.get("host"));
  if (!host || !allowed.has(host)) {
    return forbidden("host");
  }

  // `Origin` is absent on non-browser clients; present (incl. the literal
  // "null") on every browser cross-origin request. Validate it only when sent.
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const originHost = hostnameOf(origin);
    if (!originHost || !allowed.has(originHost)) {
      return forbidden("origin");
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: "/api/:path*",
};
