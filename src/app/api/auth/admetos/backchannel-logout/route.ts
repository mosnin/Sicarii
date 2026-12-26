import { NextResponse } from "next/server";

import { isAdmetosEnabled } from "@/lib/admetos/config";
import { backchannelLogout } from "@/lib/admetos/flow";
import { admetosRuntime, jwksFor } from "@/lib/admetos/server";
import { currentTraceparent, TRACEPARENT_HEADER, traceIdOf } from "@/lib/admetos/trace";
import { observed } from "@/lib/admetos/observability";

export const dynamic = "force-dynamic";

/**
 * OIDC Back-Channel Logout 1.0: Admetos POSTs a signed logout_token; the
 * matching sessions (by sid, or every session of the sub) end. A replayed
 * token is refused. Runs inside the issuer's trace (traceparent).
 */
export function POST(request: Request) {
  return observed("scalar.session.logout", () => handle(request), request.headers.get(TRACEPARENT_HEADER), 2);
}

async function handle(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!isAdmetosEnabled()) {
    return NextResponse.json({ error: "not_configured" }, { status: 404, headers });
  }
  // Discovery unreachable: 503 so the issuer retries the delivery.
  const runtime = await admetosRuntime();
  if (!runtime) return NextResponse.json({ error: "unavailable" }, { status: 503, headers });

  let logoutToken: string | null = null;
  try {
    const value = (await request.formData()).get("logout_token");
    logoutToken = typeof value === "string" ? value : null;
  } catch {
    logoutToken = null;
  }
  const result = await backchannelLogout({
    config: runtime.config,
    jwks: jwksFor(runtime),
    store: runtime.store,
    logoutToken,
  });
  if (result.status !== 200) {
    console.warn(`[admetos] back-channel logout refused trace=${traceIdOf(currentTraceparent())}`, result.reason);
    return NextResponse.json({ error: "invalid_request" }, { status: 400, headers });
  }
  return new NextResponse(null, { status: 200, headers });
}
