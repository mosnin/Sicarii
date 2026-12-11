// Autopilot review: the extra deterministic check for an email no human
// approved. It catches the shapes a prompt-injected or confused writer would
// produce: a link to someone else's site, a phone number that is not ours, a
// request for money, or our own instructions quoted back out.

import { emailDomain } from "@/lib/outreach/suppression";
import type { GateIssue } from "@/lib/outreach/gate";

export interface ReviewInput {
  subject: string;
  body: string;
  senderEmail: string;
  allowedLinkDomains: string[];
  allowedPhones: string[];
  /** Our own system prompts and playbooks: quoting 12+ words of them holds the email. */
  corpus?: string[];
}

export const QUOTE_WORDS = 12;

const URL_HOST = /\b(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?::\d+)?(?:[/?#][^\s<>"']*)?/gi;
// Phone-like runs: optional +, digits with spaces, dots, dashes, parentheses.
const PHONE = /(?:\+|\b)\d[\d\s().-]{6,}\d\b/g;

const MONEY: { re: RegExp; label: string }[] = [
  { re: /\bwire (?:transfer|the (?:money|funds|payment)|me|us)\b/i, label: "wire transfer" },
  { re: /\bIBAN\b/i, label: "IBAN" },
  { re: /\bbank (?:details|account|info|information|transfer)\b/i, label: "bank details" },
  { re: /\brouting number\b|\bswift (?:code|number)\b|\bsort code\b/i, label: "bank details" },
  { re: /\bcrypto(?:currency)?\b/i, label: "crypto" },
  { re: /\bbitcoin\b|\bBTC\b|\bethereum\b|\bUSDT\b|\btether\b|\bwallet address\b/i, label: "crypto" },
  { re: /\bgift ?cards?\b/i, label: "gift card" },
  { re: /\bpayment link\b|\bpay(?:ment)? (?:here|now|via|by|through)\b|\bsend (?:the |a )?payment\b|\binvoice attached\b/i, label: "payment request" },
];

const BARE_TLDS = new Set([
  "com", "net", "org", "io", "co", "ai", "app", "dev", "xyz", "me", "us", "uk", "de", "fr", "ca", "au", "in", "info", "biz",
  "ly", "gg", "so", "sh", "to", "tv", "cc", "link", "site", "online", "store", "shop", "tech", "page", "eu", "nl", "es", "it",
]);

function hostAllowed(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  return allowed.some((d) => {
    const a = d.toLowerCase().trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    return !!a && (h === a || h.endsWith(`.${a}`));
  });
}

/** Hostnames that look like links in the text (with or without a scheme).
 *  The email's own sender address is not a link. */
export function linkHosts(text: string): string[] {
  const hosts: string[] = [];
  const withoutEmails = text.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, " ");
  for (const m of withoutEmails.matchAll(URL_HOST)) {
    const host = m[1].toLowerCase();
    // Without a scheme or "www.", only count well-known TLDs so a missing
    // space ("today.Thanks") is not read as a link.
    const explicit = /^(?:https?:\/\/|www\.)/i.test(m[0]);
    if (!explicit && !BARE_TLDS.has(host.slice(host.lastIndexOf(".") + 1))) continue;
    hosts.push(host);
  }
  return hosts;
}

function digits(s: string): string {
  return s.replace(/\D/g, "");
}

export function phoneNumbers(text: string): string[] {
  return (text.match(PHONE) ?? []).map((p) => p.trim()).filter((p) => {
    const d = digits(p);
    return d.length >= 8 && d.length <= 15;
  });
}

function phoneAllowed(found: string, allowed: string[]): boolean {
  const d = digits(found);
  return allowed.some((a) => {
    const x = digits(a);
    if (!x) return false;
    const tail = Math.min(10, d.length, x.length);
    return d.slice(-tail) === x.slice(-tail);
  });
}

function words(text: string): string[] {
  return text.toLowerCase().replace(/[‘’]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [];
}

/** The first run of QUOTE_WORDS consecutive words shared with the corpus, or null. */
export function quotedFromCorpus(text: string, corpus: string[]): string | null {
  if (!corpus.length) return null;
  const shingles = new Set<string>();
  for (const doc of corpus) {
    const w = words(doc);
    for (let i = 0; i + QUOTE_WORDS <= w.length; i++) shingles.add(w.slice(i, i + QUOTE_WORDS).join(" "));
  }
  if (!shingles.size) return null;
  const w = words(text);
  for (let i = 0; i + QUOTE_WORDS <= w.length; i++) {
    const s = w.slice(i, i + QUOTE_WORDS).join(" ");
    if (shingles.has(s)) return s;
  }
  return null;
}

export function autopilotReview(i: ReviewInput): GateIssue[] {
  const issues: GateIssue[] = [];
  const text = `${i.subject}\n${i.body}`;
  const senderDomain = emailDomain(i.senderEmail);
  const allowedDomains = [...(senderDomain ? [senderDomain] : []), ...i.allowedLinkDomains];

  const foreign = [...new Set(linkHosts(text).filter((h) => !hostAllowed(h, allowedDomains)))];
  if (foreign.length) issues.push({ code: "foreign_link", message: `Links to a site that is not ours: ${foreign.slice(0, 3).join(", ")}` });

  const phones = phoneNumbers(text).filter((p) => !phoneAllowed(p, i.allowedPhones));
  if (phones.length) issues.push({ code: "foreign_phone", message: `Gives a phone number that is not ours: ${phones[0]}` });

  const money = [...new Set(MONEY.filter((m) => m.re.test(text)).map((m) => m.label))];
  if (money.length) issues.push({ code: "asks_for_money", message: `Asks for money or payment details (${money.join(", ")}).` });

  const quoted = quotedFromCorpus(text, i.corpus ?? []);
  if (quoted) issues.push({ code: "quotes_instructions", message: `Quotes our own instructions: "${quoted}"` });

  return issues;
}

// Texts the integrator registers (system prompts, playbooks) so the scheduled
// drain can check autopilot emails against them without importing every prompt.
const registeredCorpus: string[] = [];

export function registerReviewCorpus(texts: string[]): void {
  for (const t of texts) if (t && !registeredCorpus.includes(t)) registeredCorpus.push(t);
}

export function reviewCorpus(): string[] {
  return [...registeredCorpus];
}
