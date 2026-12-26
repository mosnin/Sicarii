// Free email pattern inference. Pure functions, no network.
//
// 1. Harvest the addresses a company publishes on its OWN pages (plain text,
//    mailto links, Cloudflare email protection, "name [at] domain [dot] com"
//    obfuscation, HTML entities). Only addresses on the company's domain count.
// 2. Learn the domain's address format only from addresses whose local part
//    matches exactly ONE named person on the site under exactly ONE format.
// 3. Guess a person's address from that format, but never when another named
//    person at the same company would render to the same address.
//
// A guess is a guess: it is stored with emailStatus "guess" and is never sent
// to until a verifier says the mailbox exists.

import { decodeEntities, foldName, onDomain } from "@/lib/prospecting/html";

export const EMAIL_PATTERNS = ["first.last", "first", "flast", "firstl", "f.last", "last"] as const;
export type EmailPattern = (typeof EMAIL_PATTERNS)[number];

export interface PersonName {
  first: string;
  last?: string | null;
}

/** Split a display name into first and last (middle names dropped). */
export function splitPersonName(full: string): PersonName | null {
  const parts = full
    .replace(/\([^)]*\)/g, " ")
    .replace(/[,.]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((p) => !/^(mr|mrs|ms|dr|prof|jr|sr|ii|iii|iv|phd|md|cpa|esq)$/i.test(p));
  if (parts.length === 0) return null;
  if (parts.length === 1) return { first: parts[0], last: null };
  return { first: parts[0], last: parts[parts.length - 1] };
}

/** Render a person's local part under a pattern, or null if a part is missing. */
export function renderLocal(pattern: EmailPattern, person: PersonName): string | null {
  const f = foldName(person.first);
  const l = person.last ? foldName(person.last) : "";
  if (!f) return null;
  switch (pattern) {
    case "first":
      return f;
    case "first.last":
      return l ? `${f}.${l}` : null;
    case "flast":
      return l ? `${f[0]}${l}` : null;
    case "firstl":
      return l ? `${f}${l[0]}` : null;
    case "f.last":
      return l ? `${f[0]}.${l}` : null;
    case "last":
      return l || null;
  }
}

/** Decode a Cloudflare `data-cfemail` hex string (first byte is the XOR key). */
export function decodeCfEmail(hex: string): string | null {
  const clean = hex.trim();
  if (!/^[0-9a-f]+$/i.test(clean) || clean.length < 4 || clean.length % 2 !== 0) return null;
  const key = parseInt(clean.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < clean.length; i += 2) {
    out += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16) ^ key);
  }
  return out;
}

const EMAIL_RE = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const ASSET_TLD = /\.(png|jpe?g|gif|webp|svg|css|js|ico|avif)$/i;

function cleanAddress(raw: string): string | null {
  const a = raw.trim().toLowerCase().replace(/^mailto:/, "").replace(/[.,;:)]+$/, "");
  if (!/^[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(a)) return null;
  if (ASSET_TLD.test(a)) return null; // "logo@2x.png" is an image, not a mailbox
  const local = a.split("@")[0];
  if (/^[0-9a-f]{16,}$/.test(local)) return null; // tracking hashes (e.g. Sentry DSNs)
  return a;
}

/**
 * Every address on `domain` (or a subdomain) published in the HTML.
 * Handles plain text, mailto:, entities, Cloudflare protection and
 * "[at]"/"[dot]" spelling. Returns unique lowercase addresses.
 */
export function harvestEmails(html: string, domain: string): string[] {
  const found = new Set<string>();
  const add = (raw: string | null) => {
    const a = raw ? cleanAddress(raw) : null;
    if (a && onDomain(a.split("@")[1], domain)) found.add(a);
  };

  // Cloudflare email protection: data-cfemail="..." and the /cdn-cgi link form.
  for (const m of html.matchAll(/data-cfemail\s*=\s*["']([0-9a-f]+)["']/gi)) add(decodeCfEmail(m[1]));
  for (const m of html.matchAll(/\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi)) add(decodeCfEmail(m[1]));

  // Entities first (&#64; is "@"), then URL-decoding of mailto targets.
  const decoded = decodeEntities(html);
  for (const m of decoded.matchAll(/mailto:([^"'?\s>]+)/gi)) {
    let target = m[1];
    try {
      target = decodeURIComponent(target);
    } catch {
      // keep the raw form
    }
    add(target);
  }

  // Spelled-out obfuscation: "jane [at] acme [dot] com", "jane(at)acme(dot)com",
  // "jane {at} acme {dot} co {dot} uk". Brackets are required so ordinary prose
  // ("meet at noon") is never read as an address.
  const text = decoded.replace(/<[^>]+>/g, " ");
  const obf = /([a-z0-9][a-z0-9._%+-]{0,63})\s*[[({]\s*at\s*[\])}]\s*([a-z0-9-]+(?:(?:\s*[[({]\s*dot\s*[\])}]\s*|\.)[a-z0-9-]+)+)/gi;
  for (const m of text.matchAll(obf)) {
    const host = m[2].replace(/\s*[[({]\s*dot\s*[\])}]\s*/gi, ".");
    add(`${m[1]}@${host}`);
  }

  for (const m of text.matchAll(EMAIL_RE)) add(m[0]);
  return [...found];
}

const GENERIC_LOCALS = new Set([
  "info", "hello", "hi", "office", "contact", "contactus", "admin", "team", "sales", "support",
  "help", "enquiries", "inquiries", "mail", "email", "bookings", "booking", "reservations",
  "careers", "jobs", "hr", "billing", "accounts", "marketing", "press", "media", "privacy",
  "noreply", "no-reply", "webmaster", "service", "customerservice", "orders", "studio", "general",
]);

/** True for role inboxes like info@ and hello@ (never a person). */
export function isGenericLocal(local: string): boolean {
  return GENERIC_LOCALS.has(local.toLowerCase());
}

export interface PatternMatch {
  address: string;
  person: PersonName;
  pattern: EmailPattern;
}

/**
 * The people (and format) a local part could belong to. Ambiguous when more
 * than one (person, pattern) pair renders to it.
 */
export function matchesForLocal(local: string, people: PersonName[]): { person: PersonName; pattern: EmailPattern }[] {
  const l = local.toLowerCase();
  const hits: { person: PersonName; pattern: EmailPattern }[] = [];
  for (const person of people) {
    for (const pattern of EMAIL_PATTERNS) {
      if (renderLocal(pattern, person) === l) hits.push({ person, pattern });
    }
  }
  return hits;
}

export interface LearnedPattern {
  pattern: EmailPattern;
  evidence: PatternMatch[];
}

/**
 * Learn the domain's format from harvested addresses and the people named on
 * the site. Only unambiguous matches vote; a tie between formats learns
 * nothing (null) rather than picking one.
 */
export function learnPattern(addresses: string[], people: PersonName[]): LearnedPattern | null {
  const votes = new Map<EmailPattern, PatternMatch[]>();
  for (const address of addresses) {
    const local = address.split("@")[0];
    if (isGenericLocal(local)) continue;
    const hits = matchesForLocal(local, people);
    if (hits.length !== 1) continue; // nobody, or more than one reading: no vote
    const { person, pattern } = hits[0];
    const list = votes.get(pattern) ?? [];
    list.push({ address, person, pattern });
    votes.set(pattern, list);
  }
  const ranked = [...votes.entries()].sort((a, b) => b[1].length - a[1].length);
  if (ranked.length === 0) return null;
  if (ranked.length > 1 && ranked[0][1].length === ranked[1][1].length) return null;
  return { pattern: ranked[0][0], evidence: ranked[0][1] };
}

function samePerson(a: PersonName, b: PersonName): boolean {
  return foldName(a.first) === foldName(b.first) && foldName(a.last ?? "") === foldName(b.last ?? "");
}

/**
 * Guess `person`'s address at `domain` under `pattern`. Returns null when the
 * pattern needs a part the name lacks, or when any OTHER named person at the
 * company renders to the same local part (two Sams under "first").
 */
export function guessAddress(
  pattern: EmailPattern,
  person: PersonName,
  colleagues: PersonName[],
  domain: string,
): string | null {
  const local = renderLocal(pattern, person);
  if (!local || isGenericLocal(local)) return null;
  for (const other of colleagues) {
    if (samePerson(other, person)) continue;
    if (renderLocal(pattern, other) === local) return null;
  }
  return `${local}@${domain.toLowerCase()}`;
}

/** The harvested address that unambiguously belongs to `person`, if any. */
export function publishedAddressFor(person: PersonName, addresses: string[], people: PersonName[]): string | null {
  const everyone = people.some((p) => samePerson(p, person)) ? people : [...people, person];
  for (const address of addresses) {
    const local = address.split("@")[0];
    if (isGenericLocal(local)) continue;
    const hits = matchesForLocal(local, everyone);
    if (hits.length === 1 && samePerson(hits[0].person, person)) return address;
  }
  return null;
}

/** The first published role inbox (info@, hello@, office@, contact@) on the domain. */
export function genericInbox(addresses: string[]): string | null {
  const order = ["info", "hello", "office", "contact"];
  for (const want of order) {
    const hit = addresses.find((a) => a.split("@")[0] === want);
    if (hit) return hit;
  }
  return null;
}
