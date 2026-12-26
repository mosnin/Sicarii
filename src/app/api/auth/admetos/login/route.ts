import { z } from "zod";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { requestedOrganization } from "@/lib/admetos/workspaces";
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

  // The Accounts product card may start a first sign-in before there is
  // a local team mapping. It can request an org, never authorize it. Pin
  // the hint in the signed flow and require Accounts to return that org.
  let targetOrg: string | undefined;
  if (searchParams.has("org_hint")) {
    const hints = searchParams.getAll("org_hint");
    if (hints.length !== 1 || !/^org_[A-Za-z0-9]{8,64}$/.test(hints[0]) || searchParams.has("workspace"))
      return NextResponse.redirect(new URL("/sign-in?error=admetos_workspace", origin), {
        status: 303,
        headers: { "Cache-Control": "no-store" },
      });
    targetOrg = hints[0];
  } else if (searchParams.get("switch") === "1" && searchParams.has("workspace")) {
    const id = z.string().uuid().safeParse(searchParams.get("workspace"));
    const ctx = await getAuthContextOrNull();
    if (ctx && id.success)
      targetOrg = (await requestedOrganization(ctx.actor.id, id.data, runtime.config.issuer)) ?? undefined;
    if (!targetOrg) {
      const choose = new URL("/api/auth/admetos/login", origin);
      choose.searchParams.set("switch", "1");
      choose.searchParams.set("redirect_url", redirectTo);
      return NextResponse.redirect(choose, { status: 303, headers: { "Cache-Control": "no-store" } });
    }
  }
  const { url, flowToken } = await startSignIn({
    config: runtime.config,
    discovery: runtime.discovery,
    key: runtime.flowKey,
    redirectTo,
    ...(targetOrg ? { targetOrg } : {}),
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
