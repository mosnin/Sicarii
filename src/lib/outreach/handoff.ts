// Handoff (Card 0020, gap row 23). When a reply accepts the offer and the
// tenant set OutreachSettings.handoffUrl, Scalar POSTs one signed JSON event to
// that URL so another system (a booking tool, an onboarding agent) can take
// over. Best effort: SSRF-guarded, 10 second timeout, never throws.
//
// Signature: X-Scalar-Signature: sha256=<hex HMAC-SHA256 of the raw body>,
// keyed with HANDOFF_SECRET (falling back to MAIL_OAUTH_STATE_SECRET). With no
// secret configured nothing is sent: an unsigned handoff could be forged.

import { createHmac } from "node:crypto";
import { safeHttpUrl, resolvesToPublicIp } from "@/lib/ssrf";

export interface HandoffPayload {
  event: "offer.accepted";
  createdAt: string;
  contact: { id: string; name: string | null; email: string | null; company: string | null; title: string | null };
  message: { id: string; subject: string | null; excerpt: string; receivedAt: string };
  intentReason: string | null;
}

function secret(): string | null {
  return process.env.HANDOFF_SECRET || process.env.MAIL_OAUTH_STATE_SECRET || null;
}

export function signHandoff(body: string, key: string): string {
  return `sha256=${createHmac("sha256", key).update(body).digest("hex")}`;
}

export async function sendHandoff(url: string | null | undefined, payload: HandoffPayload): Promise<{ sent: boolean; status?: number; reason?: string }> {
  if (!url) return { sent: false, reason: "no handoff URL" };
  const key = secret();
  if (!key) return { sent: false, reason: "HANDOFF_SECRET not configured" };
  const safe = safeHttpUrl(url);
  if (!safe) return { sent: false, reason: "handoff URL is not a public https URL" };
  if (!(await resolvesToPublicIp(safe.hostname))) return { sent: false, reason: "handoff host resolves to a private address" };
  const body = JSON.stringify(payload);
  try {
    const res = await fetch(safe.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Scalar-Handoff/1", "X-Scalar-Signature": signHandoff(body, key) },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    return { sent: res.ok, status: res.status };
  } catch (e) {
    console.warn("[handoff] POST failed", e instanceof Error ? e.message : e);
    return { sent: false, reason: "request failed" };
  }
}
