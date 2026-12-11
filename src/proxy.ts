import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import type { NextFetchEvent } from "next/server";
import { admetosConfig } from "@/lib/admetos/config";
import { deriveKey, readSessionToken, SESSION_COOKIE } from "@/lib/admetos/session";

const isPublicRoute = createRouteMatcher([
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
  // MCP server + OAuth endpoints do their own auth (Bearer / OAuth / Clerk).
  "/api/mcp(.*)",
  "/api/oauth(.*)",
  // The OAuth 2.1 authorization server. The token, revoke, userinfo and
  // register endpoints authenticate themselves; /oauth/authorize is a page that
  // sends signed-out visitors to /sign-in itself, keeping its query intact so
  // they come back to the same authorization request.
  "/oauth(.*)",
  // x402 payment endpoints resolve the user from an API key or Clerk session
  // themselves, and the payment proof is the X-PAYMENT header.
  "/api/x402(.*)",
  "/.well-known(.*)",
  // Sign in with Admetos: login, callback, sign-out, and the back-channel
  // logout endpoint the issuer POSTs to (it authenticates by signed token).
  "/api/auth/admetos(.*)",
]);

const clerkHandler = clerkMiddleware(async (auth, req) => {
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
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const signIn = new URL("/sign-in", req.url);
    signIn.searchParams.set("redirect_url", `${req.nextUrl.pathname}${req.nextUrl.search}`);
    return NextResponse.redirect(signIn);
  }

  // Send signed-out users to /sign-in (instead of a 404). The redirect URL
  // is hardcoded because the deployment's env vars are integration-managed.
  await auth.protect({
    unauthenticatedUrl: new URL("/sign-in", req.url).toString(),
  });
});

export function proxy(request: NextRequest, event: NextFetchEvent) {
  return clerkHandler(request, event);
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
