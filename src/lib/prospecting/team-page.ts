// Team-page people extraction. Pure functions, no network.
//
// Finds the pages a small business uses to say who runs it (team, about,
// our story, leadership, staff), and pulls named people out of them from three
// kinds of evidence: name + title cards, phrases like "owned and operated by"
// or "founded by", and schema.org Person / founder / employee JSON-LD.
//
// Accuracy first: headings, testimonials ("- Jane, customer"), former owners
// and officers of OTHER organizations are rejected. A person only counts when
// they are named on the company's own domain (the caller guarantees the page
// came from it).

import { decodeEntities, extractLinks, jsonLdBlocks, onDomain, walkJson } from "@/lib/prospecting/html";

export const MAX_TEAM_PAGES = 6;

const TEAM_PATH = /(^|[/_-])(team|our-team|meet-the-team|meet-us|about|about-us|our-story|story|leadership|management|staff|people|who-we-are|founders?|owners?|crew|our-people|meet)([/_.-]|$)/i;
const TEAM_TEXT = /\b(team|about|our story|leadership|management|staff|our people|who we are|founders?|meet (the|our)|meet us|owners?)\b/i;
const SKIP_EXT = /\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|mp4|mp3)(\?|#|$)/i;

/** Same-domain links that look like team/about pages, best first, max 6. */
export function findTeamLinks(html: string, baseUrl: string, domain: string): string[] {
  const scored = new Map<string, number>();
  for (const link of extractLinks(html, baseUrl)) {
    let u: URL;
    try {
      u = new URL(link.href);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    if (!onDomain(u.hostname, domain)) continue;
    if (SKIP_EXT.test(u.pathname)) continue;
    const path = u.pathname.toLowerCase();
    if (path === "/" || path === "") continue;
    const pathHit = TEAM_PATH.test(path);
    const textHit = TEAM_TEXT.test(link.text);
    if (!pathHit && !textHit) continue;
    u.hash = "";
    u.protocol = "https:";
    const key = u.toString();
    const score = (pathHit ? 2 : 0) + (textHit ? 1 : 0) + (/(team|leadership|staff|people)/.test(path) ? 1 : 0);
    scored.set(key, Math.max(scored.get(key) ?? 0, score));
  }
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_TEAM_PAGES)
    .map(([k]) => k);
}

export interface SitePerson {
  name: string;
  title: string | null;
  source: "card" | "phrase" | "jsonld";
  evidence: string;
}

/* ----------------------------- name and title tests ----------------------------- */

const NOT_NAME_WORDS = new Set(
  (
    "our the team meet about us contact home services service who we are leadership management staff " +
    "people story mission values history careers jobs join welcome hello get in touch book now learn more " +
    "read more view all testimonials reviews client clients customer customers what say board directors " +
    "company office location locations hours privacy policy terms menu blog news faq pricing gallery " +
    "founder founders owner owners ceo president director manager partner partners principal " +
    "inc llc ltd co corp group studio agency limited associates and of for with at in on to by"
  ).split(" "),
);

/** A plausible human name: 2 to 4 capitalized words, no digits, no heading words. */
export function isPlausibleName(raw: string): boolean {
  const s = raw.trim();
  if (s.length < 4 || s.length > 40) return false;
  if (/[0-9@:|/\\<>!?#$%&*=+]/.test(s)) return false;
  const words = s.split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  for (const w of words) {
    if (!/^[A-Z\u00C0-\u00DE][A-Za-z\u00C0-\u017F'.-]*$/.test(w)) return false;
    if (NOT_NAME_WORDS.has(w.toLowerCase().replace(/[.'-]/g, ""))) return false;
  }
  // ALL CAPS headings ("OUR TEAM") are already rejected by the word list; also
  // reject shouting two-letter strings like "AB CD".
  if (words.every((w) => w.length <= 2)) return false;
  return true;
}

const TITLE_WORDS =
  /\b(owner|co-?owner|founder|co-?founder|principal|managing director|director|ceo|cto|cfo|coo|cmo|chief|president|vice president|vp|head|manager|partner|proprietor|lead|officer|chair(man|woman|person)?|general manager|gm|operations|coordinator|specialist|engineer|designer|consultant|associate|attorney|lawyer|dentist|doctor|physician|therapist|technician|accountant|broker|agent|realtor|architect|chef|stylist|administrator|supervisor|superintendent|estimator|advisor|adviser|analyst|developer|producer|editor|marketing|sales|office manager)\b/i;

/** A plausible job title (short, contains a role word). */
export function isPlausibleTitle(raw: string): boolean {
  const s = raw.trim();
  if (s.length < 2 || s.length > 80) return false;
  if (/[.!?]\s+[A-Z]/.test(s)) return false; // a sentence, not a title
  return TITLE_WORDS.test(s);
}

const FORMER = /\b(former|formerly|previous|previously|retired|late|emeritus|past|in memoriam|passed away|ex-|originally owned|sold the business|until \d{4})\b/i;
const CUSTOMER = /\b(customer|client|homeowner|patient|guest|verified (buyer|purchase)|review(er)?|happy|satisfied|google review|yelp|testimonial|parent of|student)\b/i;

/** "VP at Google" or "Board member, Acme Bank": a role at ANOTHER organization. */
function roleAtOtherOrg(title: string, companyName: string | null): boolean {
  const m = /\b(?:at|of|with|for)\s+([A-Z][\w&.'-]*(?:\s+[A-Z][\w&.'-]*)*)\s*$/.exec(title.trim());
  if (!m) return false;
  const org = m[1].toLowerCase();
  if (!companyName) return true; // can't tell it is us: refuse
  const ours = companyName.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2);
  return !ours.some((w) => org.includes(w));
}

/* ----------------------------- block tokenizer ----------------------------- */

interface Block {
  text: string;
  quoted: boolean; // inside a testimonial / review / blockquote container
}

const BLOCK_TAGS = new Set([
  "p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "header", "footer",
  "td", "th", "tr", "dt", "dd", "figcaption", "figure", "blockquote", "br", "address", "nav", "ul", "ol",
  "aside", "main", "button", "cite",
]);
const VOID_TAGS = new Set(["br", "img", "hr", "meta", "link", "input", "source", "wbr", "area", "base", "col", "embed", "param", "track"]);
const QUOTE_ATTR = /(testimonial|review|quote|feedback|rating|client-say|what-clients|customer-say)/i;

/** Split HTML into short text blocks, each flagged if it sits in a quote container. */
export function textBlocks(html: string): Block[] {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const blocks: Block[] = [];
  const stack: { tag: string; quoted: boolean }[] = [];
  let buf = "";
  const inQuote = () => stack.some((s) => s.quoted);
  const flush = () => {
    const t = decodeEntities(buf).replace(/\s+/g, " ").trim();
    if (t) blocks.push({ text: t, quoted: inQuote() });
    buf = "";
  };
  const re = /<(\/?)([a-z][a-z0-9-]*)([^>]*)>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) {
    if (m[4] !== undefined) {
      buf += m[4];
      continue;
    }
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    const attrs = m[3] ?? "";
    if (BLOCK_TAGS.has(tag)) flush();
    if (VOID_TAGS.has(tag) || attrs.trim().endsWith("/")) continue;
    if (closing) {
      const idx = stack.map((s) => s.tag).lastIndexOf(tag);
      if (idx >= 0) stack.splice(idx);
    } else {
      const quoted = tag === "blockquote" || tag === "q" || QUOTE_ATTR.test(attrs);
      stack.push({ tag, quoted });
      if (stack.length > 400) stack.splice(0, stack.length - 400);
    }
  }
  flush();
  return blocks;
}

/* ----------------------------- extraction ----------------------------- */

function normName(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

function fromCards(blocks: Block[], companyName: string | null): SitePerson[] {
  const out: SitePerson[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.quoted) continue;
    // Attribution lines ("- Jane Doe, customer") are testimonials.
    if (/^[-~\u2013\u2014]\s*/.test(b.text)) continue;

    // One block "Jane Doe, Owner" / "Jane Doe - Owner" / "Jane Doe | Owner".
    const inline = /^([^,|\-\u2013\u2014]{4,40})\s*(?:,|\||\s-\s|\s\u2013\s|\s\u2014\s)\s*(.{2,80})$/.exec(b.text);
    if (inline && isPlausibleName(inline[1]) && isPlausibleTitle(inline[2])) {
      out.push({ name: normName(inline[1]), title: inline[2].trim(), source: "card", evidence: b.text.slice(0, 160) });
      continue;
    }

    // Two blocks: a name, then its title right after it.
    if (isPlausibleName(b.text) && i + 1 < blocks.length) {
      const next = blocks[i + 1];
      if (!next.quoted && isPlausibleTitle(next.text)) {
        out.push({ name: normName(b.text), title: next.text.trim(), source: "card", evidence: `${b.text} / ${next.text}`.slice(0, 160) });
        i++;
      }
    }
  }
  return out.filter((p) => {
    const t = p.title ?? "";
    if (FORMER.test(t) || CUSTOMER.test(t)) return false;
    if (roleAtOtherOrg(t, companyName)) return false;
    return true;
  });
}

const NAME_CHUNK = "[A-Z][A-Za-z\\u00C0-\\u017F'.-]+(?:\\s+[A-Z][A-Za-z\\u00C0-\\u017F'.-]+){1,3}";
const PHRASES: { re: RegExp; title: string }[] = [
  { re: new RegExp(`\\b(?:family[- ])?owned and operated by\\s+(${NAME_CHUNK}(?:\\s+(?:and|&)\\s+${NAME_CHUNK})?)`, "g"), title: "Owner" },
  { re: new RegExp(`\\b(?:is |are )?(?:owned|run) by\\s+(${NAME_CHUNK}(?:\\s+(?:and|&)\\s+${NAME_CHUNK})?)`, "g"), title: "Owner" },
  { re: new RegExp(`\\bco-founded by\\s+(${NAME_CHUNK}(?:\\s+(?:and|&)\\s+${NAME_CHUNK})?)`, "g"), title: "Co-Founder" },
  { re: new RegExp(`\\bfounded (?:in \\d{4} )?by\\s+(${NAME_CHUNK}(?:\\s+(?:and|&)\\s+${NAME_CHUNK})?)`, "g"), title: "Founder" },
];

function fromPhrases(blocks: Block[]): SitePerson[] {
  const out: SitePerson[] = [];
  for (const b of blocks) {
    if (b.quoted) continue;
    for (const { re, title } of PHRASES) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(b.text))) {
        const before = b.text.slice(Math.max(0, m.index - 60), m.index);
        if (FORMER.test(before) || /\boriginally\b/i.test(before)) continue;
        // "founded by John Smith in 1962, sold to ..." style history: skip if
        // the sentence goes on to say the business changed hands.
        const after = b.text.slice(m.index, m.index + 200);
        if (/\b(sold|passed (it )?(on|down)|handed (it )?over|retired)\b/i.test(after)) continue;
        for (const piece of m[1].split(/\s+(?:and|&)\s+/)) {
          const name = normName(piece);
          if (isPlausibleName(name)) out.push({ name, title, source: "phrase", evidence: b.text.slice(Math.max(0, m.index - 40), m.index + 120) });
        }
      }
    }
  }
  return out;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function nodeType(node: Record<string, unknown>): string[] {
  const t = node["@type"];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase());
}

function orgIsOurs(org: Record<string, unknown>, domain: string, companyName: string | null): boolean {
  const url = str(org.url) ?? str(org["@id"]);
  if (url) {
    try {
      return onDomain(new URL(url).hostname, domain);
    } catch {
      // not a URL, fall through to the name
    }
  }
  const name = str(org.name);
  if (name && companyName) return name.toLowerCase().includes(companyName.toLowerCase()) || companyName.toLowerCase().includes(name.toLowerCase());
  return !name; // an unnamed org on our own page: assume it is us
}

function fromJsonLd(html: string, domain: string, companyName: string | null): SitePerson[] {
  const out: SitePerson[] = [];
  const pushPerson = (p: unknown, fallbackTitle: string | null) => {
    if (typeof p === "string") {
      if (isPlausibleName(p)) out.push({ name: normName(p), title: fallbackTitle, source: "jsonld", evidence: `schema.org ${fallbackTitle ?? "Person"}` });
      return;
    }
    if (!p || typeof p !== "object") return;
    const node = p as Record<string, unknown>;
    const name = str(node.name);
    if (!name || !isPlausibleName(name)) return;
    const works = node.worksFor;
    if (works && typeof works === "object" && !Array.isArray(works) && !orgIsOurs(works as Record<string, unknown>, domain, companyName)) return;
    const title = str(node.jobTitle) ?? fallbackTitle;
    if (title && (FORMER.test(title) || roleAtOtherOrg(title, companyName))) return;
    out.push({ name: normName(name), title, source: "jsonld", evidence: `schema.org Person${title ? `: ${title}` : ""}` });
  };

  for (const block of jsonLdBlocks(html)) {
    walkJson(block, (node) => {
      const types = nodeType(node);
      const isOrg = types.some((t) => /organization|localbusiness|corporation|store|restaurant|service|business|clinic|office/.test(t));
      if (isOrg) {
        if (!orgIsOurs(node, domain, companyName)) return;
        for (const f of [node.founder, node.founders].flat()) pushPerson(f, "Founder");
        for (const e of [node.employee, node.employees].flat()) pushPerson(e, null);
      } else if (types.includes("person") && (str(node.jobTitle) || node.worksFor)) {
        // Person nodes need a jobTitle or worksFor: bare author bylines and
        // review authors carry neither and are skipped.
        pushPerson(node, null);
      }
    });
  }
  return out;
}

/**
 * Named people on one page of the company's own site. `domain` is the
 * company domain the page was fetched from; `companyName` helps reject
 * officers of other organizations.
 */
export function extractPeople(html: string, opts: { domain: string; companyName?: string | null }): SitePerson[] {
  const companyName = opts.companyName?.trim() || null;
  const blocks = textBlocks(html);
  const all = [...fromJsonLd(html, opts.domain, companyName), ...fromCards(blocks, companyName), ...fromPhrases(blocks)];
  // Merge by name: keep the first title we saw (JSON-LD, then cards, then phrases).
  const byName = new Map<string, SitePerson>();
  for (const p of all) {
    const key = p.name.toLowerCase();
    const existing = byName.get(key);
    if (!existing) byName.set(key, p);
    else if (!existing.title && p.title) byName.set(key, { ...existing, title: p.title });
  }
  return [...byName.values()];
}

/* ----------------------------- ICP title matching ----------------------------- */

export const OWNER_SYNONYMS = ["owner", "co-owner", "founder", "co-founder", "principal", "managing director", "ceo", "chief executive officer", "president", "proprietor"];

export const DEFAULT_ICP_TITLES = [...OWNER_SYNONYMS, "general manager", "managing partner", "partner", "director", "head of sales", "head of marketing", "vp sales", "vp marketing", "chief operating officer", "coo"];

function wordRe(term: string): RegExp {
  const esc = term.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[-\s]+/g, "[-\\s]+");
  return new RegExp(`(^|[^a-z])${esc}($|[^a-z])`, "i");
}

/**
 * The ICP title a job title matches (whole word), or null. If the ICP lists
 * any owner synonym, every owner synonym counts. "Assistant to the CEO" and
 * former roles never match.
 */
export function matchIcpTitle(title: string | null | undefined, icpTitles: string[] = DEFAULT_ICP_TITLES): string | null {
  if (!title) return null;
  const t = title.toLowerCase();
  if (/\b(assistant to|executive assistant|assistant|intern)\b/.test(t) && !/\bassistant (principal|director)\b/.test(t)) return null;
  if (FORMER.test(t)) return null;
  const wanted = icpTitles.map((x) => x.trim().toLowerCase()).filter(Boolean);
  const expanded = wanted.some((w) => OWNER_SYNONYMS.includes(w)) ? [...new Set([...OWNER_SYNONYMS, ...wanted])] : wanted;
  // Longest terms first so "managing director" wins over "director".
  for (const term of expanded.sort((a, b) => b.length - a.length)) {
    if (wordRe(term).test(t)) return term;
  }
  return null;
}

/** Rank people whose titles match the ICP; owners first. Max `limit` (default 2). */
export function pickDecisionMakers<T extends SitePerson>(people: T[], icpTitles: string[] = DEFAULT_ICP_TITLES, limit = 2): (T & { matched: string })[] {
  const matched = people
    .map((p) => ({ ...p, matched: matchIcpTitle(p.title, icpTitles) }))
    .filter((p): p is T & { matched: string } => Boolean(p.matched));
  const rank = (m: string) => {
    const i = OWNER_SYNONYMS.indexOf(m);
    return i >= 0 ? i : OWNER_SYNONYMS.length + 1;
  };
  return matched.sort((a, b) => rank(a.matched) - rank(b.matched)).slice(0, limit);
}
