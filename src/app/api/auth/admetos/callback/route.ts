import { NextResponse, type NextRequest } from "next/server";

import { preloaderCookie } from "@/components/preloader/flag";
import { completeSignIn, FLOW_COOKIE, FLOW_COOKIE_PATH } from "@/lib/admetos/flow";
import { admetosRuntime, jwksFor } from "@/lib/admetos/server";
import { SESSION_COOKIE, sessionCookieOptions, signSessionToken } from "@/lib/admetos/session";
import { ACCOUNT_LINKED_ELSEWHERE } from "@/lib/admetos/store";
import { currentTraceparent, TRACEPARENT_HEADER, traceIdOf } from "@/lib/admetos/trace";
import { observed } from "@/lib/admetos/observability";

export const dynamic = "force-dynamic";

/**
 * Finish Sign in with Admetos and open Scalar's own session cookie, inside the
 * caller's trace (traceparent), so the code exchange carries it on.
 */
export function GET(request: NextRequest) {
  return observed("scalar.session.login", () => handle(request), request.headers.get(TRACEPARENT_HEADER), 2);
}

async function handle(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  const failed = (error = "admetos") => {
    const res = NextResponse.redirect(`${origin}/sign-in?error=${error}`, { status: 303 });
    res.cookies.set(FLOW_COOKIE, "", { path: FLOW_COOKIE_PATH, maxAge: 0 });
    res.headers.set("Cache-Control", "no-store");
    return res;
  };

  const runtime = await admetosRuntime();
  if (!runtime) return failed();

  let result;
  try {
    result = await completeSignIn({
      config: runtime.config,
      discovery: runtime.discovery,
      jwks: jwksFor(runtime),
      store: runtime.store,
      key: runtime.flowKey,
      query: searchParams,
      flowToken: request.cookies.get(FLOW_COOKIE)?.value,
    });
  } catch (e) {
    console.error(`[admetos] callback failed trace=${traceIdOf(currentTraceparent())}`, e instanceof Error ? e.message : e);
    return failed();
  }
  if (!result.ok) {
    console.warn(`[admetos] sign-in refused trace=${traceIdOf(currentTraceparent())}`, result.reason);
    if (result.reason === "workspace_mismatch") return failed("admetos_workspace");
    return failed(result.reason === ACCOUNT_LINKED_ELSEWHERE ? "admetos_linked" : "admetos");
  }

  const token = await signSessionToken(
    { userId: result.userId, sessionId: result.sessionId },
    runtime.sessionKey,
    result.expiresAt,
  );
  const res = NextResponse.redirect(`${origin}${result.redirectTo}`, { status: 303 });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  res.cookies.set(FLOW_COOKIE, "", { path: FLOW_COOKIE_PATH, maxAge: 0 });
  // Play the post-sign-in preloader once (carries no identity).
  res.cookies.set(preloaderCookie);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
