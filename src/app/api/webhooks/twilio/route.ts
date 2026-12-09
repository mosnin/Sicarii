import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, gateCredential, rateLimitedResponse, refusal } from "@/lib/rate-limit";
import { receiveText, tenantForWebhookToken, verifyTwilioSignature } from "@/lib/channels/texting";
import { appBaseUrl } from "@/lib/channels/app-url";

// POST /api/webhooks/twilio?t=<webhookToken> - inbound texts from the
// workspace's own Twilio number.
//
// Identity: the `t` token only selects the tenant (looked up by its sha256);
// nothing in the body is trusted for identity. The request is accepted only
// when X-Twilio-Signature verifies (HMAC-SHA1 over the exact URL Twilio called
// plus the sorted form params) with that tenant's own auth token. STOP and the
// other carrier opt-out words revoke consent and add the number to the
// never-contact list; START is stored but never re-grants by itself.
const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

export async function POST(req: NextRequest) {
  try {
    const token = req.nextUrl.searchParams.get("t");
    const gate = await gateCredential(req, "twilio-webhook", () => tenantForWebhookToken(token));
    if (!gate.ok) {
      if (gate.retryAfter !== undefined) return rateLimitedResponse(gate.retryAfter);
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { userId, creds } = gate.value;

    const raw = await req.text();
    if (raw.length > 64 * 1024) return NextResponse.json({ error: "Too large" }, { status: 413 });
    const params: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(raw)) params[k] = v;

    // Twilio signs the public URL it called; behind a proxy req.url may differ,
    // so accept either the configured public URL or the URL as received.
    const urls = [`${appBaseUrl()}${req.nextUrl.pathname}${req.nextUrl.search}`, req.url];
    if (!verifyTwilioSignature(creds.authToken, req.headers.get("x-twilio-signature"), urls, params)) {
      return NextResponse.json({ error: "Bad signature" }, { status: 403 });
    }
    if (params.AccountSid && params.AccountSid !== creds.accountSid) {
      return NextResponse.json({ error: "Wrong account" }, { status: 403 });
    }

    const rl = await checkRateLimit(`twilio-webhook:user:${userId}`, 120, 60_000);
    if (!rl.success) return refusal(rl);

    await receiveText(userId, params);
    return new NextResponse(EMPTY_TWIML, { status: 200, headers: { "Content-Type": "text/xml" } });
  } catch (e) {
    console.error("POST /api/webhooks/twilio", e);
    return NextResponse.json({ error: "Failed" }, { status: 500 });
  }
}
