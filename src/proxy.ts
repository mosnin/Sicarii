import { NextResponse, type NextRequest } from "next/server";

import { admetosConfig } from "@/lib/admetos/config";
import { deriveKey, readSessionToken, SESSION_COOKIE } from "@/lib/admetos/session";

const publicPaths = [
  "/",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/pricing(.*)",
  "/about(.*)",
  "/contact(.*)",
  "/integrations(.*)",
  "/manifesto(.*)",
  "/faq(.*)",
  "/product(.*)",
  "/security(.*)",
  "/privacy(.*)",
  "/terms(.*)",
  "/acceptable-use(.*)",
  "/cookies(.*)",
  "/subprocessors(.*)",
  "/dpa(.*)",
  "/refund-policy(.*)",
  "/api/webhooks(.*)",
  // Recipients unsubscribing from a cold email have no Scalar session; the
  // link carries a signed token (src/lib/outreach/footer.ts).
  "/api/outreach/unsubscribe(.*)",
  "/api/inngest(.*)",
  // Operator endpoints authenticate themselves with the CRON_SECRET bearer.
  "/api/cron(.*)",
  // Env-doctor report - safe to expose: booleans + env var names only, never
  // secret values. Meant to be curled after a deploy with no shell access.
  "/api/health(.*)",
  // The MCP server authenticates its own bearer.
  "/api/mcp(.*)",
  // The OAuth 2.1 authorization server. The token, revoke, userinfo and
  // register endpoints authenticate themselves; /oauth/authorize is a page that
  // sends signed-out visitors to /sign-in itself, keeping its query intact so
  // they come back to the same authorization request.
  "/oauth(.*)",
  // x402 payment endpoints resolve the user from an API key or Admetos session
  // themselves, and the payment proof is the X-PAYMENT header.
  "/api/x402(.*)",
  "/.well-known(.*)",
  // Sign in with Admetos: login, callback, sign-out, and the back-channel
  // logout endpoint the issuer POSTs to (it authenticates by signed token).
  "/api/auth/admetos(.*)",
].map(pattern=>pattern.replace("(.*)",""));
function isPublicRoute(req:NextRequest){
  const path=req.nextUrl.pathname;
  return publicPaths.some(prefix=>path===prefix || path.startsWith(prefix+"/"));
}

const privateResponse = { "Cache-Control": "private, no-store" };

export async function proxy(req: NextRequest) {
  if (isPublicRoute(req)) return;

  // With Sign in with Admetos configured it is the only sign-in: a Clerk
  // session opens nothing. The cookie's signature is checked here; whether its
  // session is still live (not signed out, not ended by back-channel logout) is
  // checked against the database by getAuthContext on every server-side read.
  const admetos = admetosConfig();
  if (admetos) {
    const key = await deriveKey(admetos.clientSecret, "session");
    const session = await readSessionToken(req.cookies.get(SESSION_COOKIE)?.value, key);
    if (session) return;
    if (req.nextUrl.pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: privateResponse });
    }
    const signIn = new URL("/sign-in", req.url);
    signIn.searchParams.set("redirect_url", `${req.nextUrl.pathname}${req.nextUrl.search}`);
    return NextResponse.redirect(signIn, { status: 307, headers: privateResponse });
  }

  if (req.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Admetos sign-in unavailable" }, { status: 503, headers: privateResponse });
  }
  return NextResponse.redirect(new URL("/sign-in", req.url), { status: 307, headers: privateResponse });
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
