import { NextResponse } from "next/server";
import { getWorkspaceAdmin } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { siteOrigin } from "@/lib/admetos/config";
import { OpError } from "@/lib/op-error";
import { microsoftAuthUrl, microsoftConfig } from "@/lib/outreach/providers/microsoft";
import { isSecretBoxConfigured } from "@/lib/outreach/secret-box";
import {
  MAIL_OAUTH_COOKIE_OPTIONS,
  MAIL_OAUTH_NONCE_COOKIE,
  MAIL_OAUTH_PKCE_COOKIE,
  newNonce,
  pkcePair,
  signState,
} from "@/lib/outreach/providers/shared";

// GET /api/mail-oauth/microsoft/start - connect a Microsoft 365 / Outlook inbox (PKCE).
export async function GET() {
  try {
    const {account: user} = await getWorkspaceAdmin();
    const rate = await checkRateLimit(`mail-oauth:${user.id}`, 10, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    if (!microsoftConfig()) throw new OpError("Microsoft 365 is not configured (MICROSOFT_MAIL_CLIENT_ID / MICROSOFT_MAIL_CLIENT_SECRET).", 501);
    if (!isSecretBoxConfigured()) throw new OpError("Mailbox encryption is not configured (MAILBOX_SECRET_KEY).", 501);
    const nonce = newNonce();
    const { verifier, challenge } = pkcePair();
    const state = signState({ u: user.id, n: nonce, p: "microsoft", t: Date.now() });
    const res = NextResponse.redirect(microsoftAuthUrl(state, `${siteOrigin()}/api/mail-oauth/microsoft/callback`, challenge));
    res.cookies.set(MAIL_OAUTH_NONCE_COOKIE, nonce, MAIL_OAUTH_COOKIE_OPTIONS);
    res.cookies.set(MAIL_OAUTH_PKCE_COOKIE, verifier, MAIL_OAUTH_COOKIE_OPTIONS);
    return res;
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("GET /api/mail-oauth/microsoft/start", e);
    return NextResponse.json({ error: "Could not start the Microsoft connection" }, { status: 500 });
  }
}
