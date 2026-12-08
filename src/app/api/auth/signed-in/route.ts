import { NextResponse, type NextRequest } from "next/server";

import { preloaderCookie } from "@/components/preloader/flag";

export const dynamic = "force-dynamic";

/**
 * Where Clerk's sign-in lands (forceRedirectUrl): set the one-shot preloader
 * flag, then go to the dashboard. The flag carries no identity, only "play
 * the post-sign-in preloader once", and the proxy already requires a session
 * here. Sign in with Admetos sets the same flag in its own callback.
 */
export function GET(request: NextRequest) {
  const res = NextResponse.redirect(new URL("/dashboard", request.nextUrl.origin), { status: 303 });
  res.cookies.set(preloaderCookie);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
