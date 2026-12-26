import { NextRequest, NextResponse } from "next/server";
import { getWorkspaceAdmin } from "@/lib/auth-utils";
import { siteOrigin } from "@/lib/admetos/config";
import { microsoftExchangeCode } from "@/lib/outreach/providers/microsoft";
import { MAIL_OAUTH_COOKIE_OPTIONS, MAIL_OAUTH_NONCE_COOKIE, MAIL_OAUTH_PKCE_COOKIE, verifyState } from "@/lib/outreach/providers/shared";
import { upsertOAuthMailbox } from "@/lib/outreach/mailbox-operations";

function back(query: string): NextResponse {
  const res = NextResponse.redirect(`${siteOrigin()}/settings?tab=inboxes&${query}`);
  res.cookies.set(MAIL_OAUTH_NONCE_COOKIE, "", { ...MAIL_OAUTH_COOKIE_OPTIONS, maxAge: 0 });
  res.cookies.set(MAIL_OAUTH_PKCE_COOKIE, "", { ...MAIL_OAUTH_COOKIE_OPTIONS, maxAge: 0 });
  return res;
}

// GET /api/mail-oauth/microsoft/callback - Microsoft returns here; save the inbox (sealed) and go back to settings.
export async function GET(req: NextRequest) {
  try {
    const ctx = await getWorkspaceAdmin();
    const user=ctx.account;
    const q = req.nextUrl.searchParams;
    if (q.get("error")) return back(`error=${encodeURIComponent(q.get("error") ?? "denied")}`);
    const state = verifyState(q.get("state"), "microsoft");
    const cookieNonce = req.cookies.get(MAIL_OAUTH_NONCE_COOKIE)?.value;
    const verifier = req.cookies.get(MAIL_OAUTH_PKCE_COOKIE)?.value;
    if (!state || state.u !== user.id || !cookieNonce || cookieNonce !== state.n || !verifier) return back("error=invalid_state");
    const code = q.get("code");
    if (!code) return back("error=missing_code");
    const { creds, email, displayName } = await microsoftExchangeCode(code, `${siteOrigin()}/api/mail-oauth/microsoft/callback`, verifier);
    if (!creds.refreshToken) return back("error=no_refresh_token");
    await upsertOAuthMailbox(ctx, { provider: "MICROSOFT", email, displayName, creds });
    return back(`connected=microsoft&email=${encodeURIComponent(email)}`);
  } catch (e) {
    if (e instanceof Response) return e;
    console.error("GET /api/mail-oauth/microsoft/callback failed");
    return back("error=connect_failed");
  }
}
