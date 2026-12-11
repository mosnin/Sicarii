// The deterministic pre-send gate. No model, no network: the same input always
// gives the same verdict, so a human can trust why an email was held. It runs
// when a human approves, when autopilot approves, and again at send time.
// Returns a list of problems; an empty list means the email may go.

import type { OutboundKind } from "@/generated/prisma/client";
import { complianceVerdict } from "@/lib/prospecting/compliance";
import { isSuppressed, normalizeEmail } from "@/lib/outreach/suppression";

export interface GateIssue {
  code: string;
  message: string;
}

export interface GateInput {
  kind: OutboundKind;
  subject: string;
  body: string;
  toAddr: string;
  contact: { email: string | null; emailStatus: string | null };
  sendToRisky: boolean;
  suppressed: boolean;
  suppressedReason?: string | null;
}

export const SUBJECT_MAX = 90;
export const BODY_MAX_WORDS = 220;
export const REPLY_MAX_WORDS = 250;

// Spam-filter triggers and phrases that read as machine-written. Matched as
// whole words/phrases, case-insensitive. Keep entries lowercase.
export const BANNED_PHRASES: readonly string[] = [
  // spammy
  "act now",
  "100% free",
  "risk-free",
  "risk free",
  "guaranteed results",
  "click here",
  "click below",
  "limited time offer",
  "no obligation",
  "buy now",
  "order now",
  "cash bonus",
  "earn money",
  "make money fast",
  "double your",
  "exclusive deal",
  "special promotion",
  "urgent response",
  "you have been selected",
  "congratulations you",
  "winner",
  "free money",
  "no catch",
  "once in a lifetime",
  "dear friend",
  "dear sir or madam",
  // machine tells
  "i hope this email finds you well",
  "i hope this finds you well",
  "i hope this message finds you well",
  "i hope you're doing well",
  "i trust this email finds you",
  "delve",
  "in today's fast-paced",
  "in today's digital",
  "game-changer",
  "game changer",
  "unlock the power",
  "unlock your potential",
  "revolutionize",
  "seamlessly",
  "elevate your",
  "synergy",
  "synergies",
  "tapestry",
  "navigate the complexities",
  "look no further",
  "as an ai",
  "i came across your profile",
  "i wanted to reach out",
  "just following up",
  "just checking in",
  "touch base",
  "circle back",
  "cutting-edge",
  "state-of-the-art",
  "best-in-class",
];

const MERGE_TAG_PATTERNS: RegExp[] = [
  /\{\{[^}]*\}\}/, // {{first_name}}
  /\{[a-z][a-z0-9_. ]{0,30}\}/i, // {first_name}
  /\[(?:your |their |the )?(?:first|last|full)?[ _]?(?:name|company|title|role|city|industry|website|product|pain point|date|time|link)[^\]]{0,20}\]/i, // [Name], [Company]
  /%[A-Z][A-Z0-9_]{2,}%/, // %FIRSTNAME%
  /<<[^>]{1,30}>>/, // <<name>>
];

const HTML_TAG = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/i;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"']+/gi;
// Zero-width and other invisible characters, soft hyphen, bidi controls.
const INVISIBLE = /[­᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const BANNED_RES = BANNED_PHRASES.map((p) => ({ phrase: p, re: new RegExp(`(?:^|[^a-z0-9])${escapeRe(p)}(?:$|[^a-z0-9])`, "i") }));

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export function findLinks(text: string): string[] {
  return text.match(URL_RE) ?? [];
}

function normalizeQuotes(s: string): string {
  return s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

const IS_REPLY: ReadonlySet<OutboundKind> = new Set<OutboundKind>(["REPLY", "LEAD_ANSWER"]);

/** Pure gate over one email. */
export function gateEmail(i: GateInput): GateIssue[] {
  const issues: GateIssue[] = [];
  const subject = i.subject ?? "";
  const body = i.body ?? "";
  const reply = IS_REPLY.has(i.kind);

  if (!subject.trim()) issues.push({ code: "empty_subject", message: "The subject is empty." });
  if (!body.trim()) issues.push({ code: "empty_body", message: "The body is empty." });

  const both = `${subject}\n${body}`;
  for (const re of MERGE_TAG_PATTERNS) {
    const m = both.match(re);
    if (m) {
      issues.push({ code: "merge_tag", message: `Unfilled placeholder: ${m[0]}` });
      break;
    }
  }

  const plain = normalizeQuotes(both);
  const hits = BANNED_RES.filter((b) => b.re.test(plain)).map((b) => b.phrase);
  if (hits.length) issues.push({ code: "banned_phrase", message: `Reads as spam or machine-written: "${hits.slice(0, 3).join('", "')}"` });

  if (subject.length > SUBJECT_MAX) issues.push({ code: "subject_too_long", message: `Subject is ${subject.length} characters (max ${SUBJECT_MAX}).` });

  const words = countWords(body);
  const maxWords = reply ? REPLY_MAX_WORDS : BODY_MAX_WORDS;
  if (words > maxWords) issues.push({ code: "body_too_long", message: `Body is ${words} words (max ${maxWords}).` });

  const links = findLinks(body);
  if (links.length > 1) issues.push({ code: "too_many_links", message: `${links.length} links (max 1).` });

  if (HTML_TAG.test(both)) issues.push({ code: "html", message: "Contains an HTML tag. Emails go out as plain text." });

  if (INVISIBLE.test(both)) issues.push({ code: "invisible_chars", message: "Contains invisible or zero-width characters." });

  if (!i.contact.email || normalizeEmail(i.toAddr) !== normalizeEmail(i.contact.email)) {
    issues.push({ code: "recipient_mismatch", message: `The recipient (${i.toAddr}) is not this contact's email on file.` });
  }

  // Someone who wrote to us has a working address; everyone else needs a verified one.
  if (!reply) {
    const status = (i.contact.emailStatus ?? "").toLowerCase();
    if (status === "verified") {
      // ok
    } else if (status === "risky") {
      if (!i.sendToRisky) issues.push({ code: "undeliverable", message: "The address is risky and sending to risky addresses is off." });
    } else {
      issues.push({ code: "undeliverable", message: `The address is not verified (${status || "never checked"}).` });
    }
  }

  if (i.suppressed) {
    issues.push({ code: "suppressed", message: `On the never-email list${i.suppressedReason ? ` (${i.suppressedReason})` : ""}.` });
  }

  return issues;
}

/** Gate with the suppression lookup done for you. */
export async function runGate(
  userId: string,
  email: { kind: OutboundKind; subject: string; body: string; toAddr: string; contactId?: string },
  contact: { email: string | null; emailStatus: string | null },
  settings: { sendToRisky: boolean },
): Promise<GateIssue[]> {
  const s = await isSuppressed(userId, email.toAddr);
  const issues = gateEmail({ ...email, contact, sendToRisky: settings.sendToRisky, suppressed: s.suppressed, suppressedReason: s.reason ?? null });
  // Per-recipient legal check for unsolicited email (src/lib/prospecting/
  // compliance.ts). People who wrote to us (REPLY, LEAD_ANSWER) are exempt.
  // "unknown" passes: most records carry no country, and the opt-out footer
  // still applies; "blocked" and "consent_needed" hold the email.
  const contactId = (email as { contactId?: string }).contactId;
  if (contactId && email.kind !== "REPLY" && email.kind !== "LEAD_ANSWER") {
    try {
      const c = await complianceVerdict(userId, contactId);
      if (c.verdict === "blocked" || c.verdict === "consent_needed") {
        issues.push({ code: `compliance_${c.verdict}`, message: `Legal check: ${c.reason ?? c.verdict} (guidance, not legal advice).` });
      }
    } catch {
      // A failed lookup never blocks on its own; the other checks still ran.
    }
  }
  return issues;
}
