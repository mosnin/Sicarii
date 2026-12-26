// Compliance pieces for cold email: the footer (postal address + a plain
// opt-out line) and the List-Unsubscribe headers with a signed one-click link
// (RFC 8058). Replies and answers to inbound leads get neither: the person
// wrote to us.

import { timingSafeEqual } from "node:crypto";
import type { OutboundKind } from "@/generated/prisma/client";
import { siteOrigin } from "@/lib/admetos/config";
import { isStateSecretConfigured, signWith } from "@/lib/outreach/providers/shared";

const FOOTER_KINDS: ReadonlySet<OutboundKind> = new Set<OutboundKind>(["COLD", "FOLLOW_UP", "BREAKUP", "MANUAL"]);

export function needsFooter(kind: OutboundKind): boolean {
  return FOOTER_KINDS.has(kind);
}

/** The text appended under a cold email's body, or "" when none applies. */
export function buildFooter(kind: OutboundKind, s: { postalAddress: string | null; optOutLine: string }): string {
  if (!needsFooter(kind)) return "";
  const lines = [s.optOutLine?.trim(), s.postalAddress?.trim()].filter((l): l is string => !!l);
  return lines.length ? `\n\n--\n${lines.join("\n")}` : "";
}

/* ---------------------------- unsubscribe token ---------------------------- */

export interface UnsubscribeClaim {
  u: string; // tenant users.id
  e: string; // recipient address, lowercased
}

export function signUnsubscribeToken(claim: UnsubscribeClaim): string {
  const body = Buffer.from(JSON.stringify({ u: claim.u, e: claim.e.trim().toLowerCase() })).toString("base64url");
  return `${body}.${signWith("unsubscribe", body)}`;
}

export function verifyUnsubscribeToken(token: string | null | undefined): UnsubscribeClaim | null {
  if (!token || !isStateSecretConfigured()) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(signWith("unsubscribe", body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as UnsubscribeClaim;
    if (typeof c.u !== "string" || typeof c.e !== "string" || !c.e.includes("@")) return null;
    return c;
  } catch {
    return null;
  }
}

export function unsubscribeUrl(claim: UnsubscribeClaim): string | null {
  if (!isStateSecretConfigured()) return null;
  return `${siteOrigin()}/api/outreach/unsubscribe?t=${encodeURIComponent(signUnsubscribeToken(claim))}`;
}

/** List-Unsubscribe (mailto + https) and List-Unsubscribe-Post for cold email. */
export function unsubscribeHeaders(kind: OutboundKind, userId: string, to: string, senderEmail: string): Record<string, string> {
  if (!needsFooter(kind)) return {};
  const mailto = `<mailto:${senderEmail}?subject=unsubscribe>`;
  const url = unsubscribeUrl({ u: userId, e: to });
  if (!url) return { "List-Unsubscribe": mailto };
  return { "List-Unsubscribe": `${mailto}, <${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}
