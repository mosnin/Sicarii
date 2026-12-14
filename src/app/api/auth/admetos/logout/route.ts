import { NextResponse, type NextRequest } from "next/server";

import { admetosConfig } from "@/lib/admetos/config";
import { admetosRuntime, admetosStore, readAdmetosCookie } from "@/lib/admetos/server";
import { SESSION_COOKIE } from "@/lib/admetos/session";

export const dynamic = "force-dynamic";

/**
 * Sign out: revoke this session's row (so a copied cookie stops working),
 * clear the cookie, then continue to the issuer's end_session_endpoint, which
 * ends the Admetos session and, through back-channel logout, the person's
 * sessions in the other apps.
 */
export async function POST(request: NextRequest) {
  const { origin } = request.nextUrl;
  const home = () => {
    const res = NextResponse.redirect(`${origin}/`, { status: 303 });
    res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
    return res;
  };
  if (!admetosConfig()) return home();

  const claims = await readAdmetosCookie();
  if (claims) {
    try {
      await admetosStore().revokeSession(claims.sessionId);
    } catch (e) {
      console.error("[admetos] sign-out revoke failed", e instanceof Error ? e.message : e);
    }
  }

  const runtime = await admetosRuntime();
  const endSession = runtime?.discovery.end_session_endpoint;
  if (!runtime || !endSession) return home();
  const url = new URL(endSession);
  url.searchParams.set("client_id", runtime.config.clientId);
  url.searchParams.set("post_logout_redirect_uri", runtime.config.postLogoutRedirectUri);
  const res = NextResponse.redirect(url.toString(), { status: 303 });
  res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}
