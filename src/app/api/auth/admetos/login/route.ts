import { NextResponse, type NextRequest } from "next/server";

import { isAdmetosEnabled, safeRedirectPath, siteOrigin } from "@/lib/admetos/config";
import { FLOW_COOKIE, FLOW_COOKIE_PATH, FLOW_TTL_SECONDS, startSignIn } from "@/lib/admetos/flow";
import { admetosRuntime } from "@/lib/admetos/server";

export const dynamic = "force-dynamic";

/** Start Sign in with Admetos: authorization code + PKCE S256, state and nonce in a signed cookie. */
export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  if (!isAdmetosEnabled()) return new NextResponse(null, { status: 404 });
  const runtime = await admetosRuntime();
  if (!runtime) return NextResponse.redirect(`${origin}/sign-in?error=admetos`, { status: 303 });

  // Only a same-site path survives, whether given relative or as an absolute
  // URL on this host or the configured public origin.
  const requested = searchParams.get("redirect_url");
  let redirectTo = safeRedirectPath(requested, origin, "");
  if (!redirectTo) redirectTo = safeRedirectPath(requested, siteOrigin());

  const { url, flowToken } = await startSignIn({
    config: runtime.config,
    discovery: runtime.discovery,
    key: runtime.flowKey,
    redirectTo,
  });
  const target = new URL(url);
  if (searchParams.get("switch") === "1") target.searchParams.set("prompt", "select_account");
  const res = NextResponse.redirect(target, { status: 303 });
  res.cookies.set(FLOW_COOKIE, flowToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // Lax: the callback is a top-level GET navigation back from the issuer.
    sameSite: "lax",
    path: FLOW_COOKIE_PATH,
    maxAge: FLOW_TTL_SECONDS,
  });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
