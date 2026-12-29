import { NextResponse } from "next/server";
import { getWorkspaceAdmin } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { siteOrigin } from "@/lib/admetos/config";
import { OpError } from "@/lib/op-error";
import { googleAuthUrl, googleConfig } from "@/lib/outreach/providers/gmail";
import { isSecretBoxConfigured } from "@/lib/outreach/secret-box";
import { MAIL_OAUTH_COOKIE_OPTIONS, MAIL_OAUTH_NONCE_COOKIE, newNonce, signState } from "@/lib/outreach/providers/shared";

// GET /api/mail-oauth/google/start - send the signed-in founder to Google to connect Gmail.
export async function GET() {
  try {
    const {account: user} = await getWorkspaceAdmin();
    const rate = await checkRateLimit(`mail-oauth:${user.id}`, 10, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    if (!googleConfig()) throw new OpError("Gmail is not configured (GOOGLE_MAIL_CLIENT_ID / GOOGLE_MAIL_CLIENT_SECRET).", 501);
    if (!isSecretBoxConfigured()) throw new OpError("Mailbox encryption is not configured (MAILBOX_SECRET_KEY).", 501);
    const nonce = newNonce();
    const state = signState({ u: user.id, n: nonce, p: "google", t: Date.now() });
    const res = NextResponse.redirect(googleAuthUrl(state, `${siteOrigin()}/api/mail-oauth/google/callback`));
    res.cookies.set(MAIL_OAUTH_NONCE_COOKIE, nonce, MAIL_OAUTH_COOKIE_OPTIONS);
    return res;
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("GET /api/mail-oauth/google/start", e);
    return NextResponse.json({ error: "Could not start the Gmail connection" }, { status: 500 });
  }
}
