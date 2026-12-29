// Website signals: the catalog and the pure detectors. No network here (see
// profile.ts for fetching and recording). Every detector reads only what the
// company itself publishes: its homepage HTML, robots.txt and sitemap.xml.
//
// A signal is recorded as an EntitySignal observation: num carries a number
// (a count, months, an amount) or 1 for "present"; a signal that disappears
// later is recorded once with num 0, so "newest observation wins" stays true.

import { detectTech } from "@/lib/enrich/technographics";
import { extractLinks, htmlToText, jsonLdBlocks, onDomain } from "@/lib/prospecting/html";

export type SignalCost = "free" | "paid";
export type SignalStage = "homepage" | "robots" | "sitemap" | "careers" | "search";

export interface SignalDef {
  code: string;
  label: string;
  description: string;
  cost: SignalCost;
  stage: SignalStage;
  numeric?: boolean; // num is a meaningful number (use ranges in cohorts)
}

export const SIGNAL_CATALOG: readonly SignalDef[] = [
  { code: "RUNNING_GOOGLE_ADS", label: "Runs Google Ads", description: "The homepage loads a Google Ads conversion tag (AW-) or Google ad services.", cost: "free", stage: "homepage" },
  { code: "RUNNING_META_ADS", label: "Runs Meta ads", description: "The homepage loads the Meta (Facebook) pixel.", cost: "free", stage: "homepage" },
  { code: "TECH_STACK", label: "Tech stack", description: "Technologies fingerprinted from the homepage. num is how many were found.", cost: "free", stage: "homepage", numeric: true },
  { code: "NO_SCHEMA_MARKUP", label: "No schema markup", description: "The homepage has no JSON-LD or schema.org microdata.", cost: "free", stage: "homepage" },
  { code: "NO_ONLINE_BOOKING", label: "No online booking", description: "No known booking widget on the homepage. Low confidence: booking can live on another page.", cost: "free", stage: "homepage" },
  { code: "SITE_PAGE_COUNT", label: "Site page count", description: "How many URLs the sitemap lists.", cost: "free", stage: "sitemap", numeric: true },
  { code: "BLOG_STALE", label: "Blog gone quiet", description: "The newest blog post in the sitemap is over 12 months old. num is months since.", cost: "free", stage: "sitemap", numeric: true },
  { code: "BLOCKS_AI_CRAWLERS", label: "Blocks AI crawlers", description: "robots.txt disallows GPTBot, ClaudeBot, CCBot or Google-Extended from the whole site.", cost: "free", stage: "robots" },
  { code: "INCUMBENT_AGENCY", label: "Has a web agency", description: "The footer credits an agency (\"website by\", \"designed by\"). num is confidence 0 to 1.", cost: "free", stage: "homepage", numeric: true },
  { code: "CONTACT_FORM_URL", label: "Contact form", description: "The page where the company takes enquiries.", cost: "free", stage: "homepage" },
  { code: "YC_BACKED", label: "Y Combinator backed", description: "The company's own site says it is backed by Y Combinator.", cost: "free", stage: "homepage" },
  { code: "ACCELERATOR", label: "Accelerator backed", description: "The company's own site names an accelerator (Techstars, 500 Global and others).", cost: "free", stage: "homepage" },
  { code: "FUNDING_ROUND", label: "Recent funding round", description: "The company's own site announces a round dated within 18 months. num is the amount in USD.", cost: "free", stage: "homepage", numeric: true },
  { code: "HIRING_ROLE", label: "Hiring for a target role", description: "An open role on the company's public job board matches your hiring titles. A closed role is recorded with num 0.", cost: "free", stage: "careers" },
  { code: "OPEN_ROLES", label: "Open roles", description: "How many roles the company's public job board lists.", cost: "free", stage: "careers", numeric: true },
  { code: "SERP_RANK", label: "Search rank", description: "Where the company ranks for your keyword in Google results. Collected by a paid search, not by the free profile.", cost: "paid", stage: "search", numeric: true },
];

export const FREE_SIGNAL_CODES = SIGNAL_CATALOG.filter((s) => s.cost === "free").map((s) => s.code);
export const SIGNAL_CODES = new Set(SIGNAL_CATALOG.map((s) => s.code));

export interface Observation {
  code: string;
  num: number | null;
  text?: string | null;
  evidence?: string | null;
}

/* ----------------------------- homepage detectors ----------------------------- */

export function detectGoogleAds(html: string): Observation | null {
  const aw = /\bAW-\d{6,12}\b/.exec(html);
  if (aw) return { code: "RUNNING_GOOGLE_ADS", num: 1, text: aw[0], evidence: "Google Ads conversion tag" };
  if (/googleadservices\.com|googleads\.g\.doubleclick\.net/i.test(html)) {
    return { code: "RUNNING_GOOGLE_ADS", num: 1, evidence: "Loads Google ad services" };
  }
  return null;
}

export function detectMetaAds(html: string): Observation | null {
  const id = /fbq\(\s*['"]init['"]\s*,\s*['"](\d{6,20})['"]/.exec(html);
  if (id) return { code: "RUNNING_META_ADS", num: 1, text: id[1], evidence: "Meta pixel init" };
  if (/connect\.facebook\.net\/[^"']*\/fbevents\.js/i.test(html)) return { code: "RUNNING_META_ADS", num: 1, evidence: "Loads the Meta pixel" };
  return null;
}

export function detectTechStack(html: string, headers: Record<string, string>): Observation | null {
  const tech = detectTech(html, headers);
  if (tech.length === 0) return null;
  return { code: "TECH_STACK", num: tech.length, text: tech.map((t) => t.name).join(", ").slice(0, 500), evidence: "Homepage fingerprint" };
}

export function hasSchemaMarkup(html: string): boolean {
  return jsonLdBlocks(html).length > 0 || /\bitemtype\s*=\s*["']https?:\/\/schema\.org\//i.test(html) || /application\/ld\+json/i.test(html);
}

const BOOKING_WIDGETS: { name: string; re: RegExp }[] = [
  { name: "Calendly", re: /calendly\.com/i },
  { name: "Acuity", re: /acuityscheduling\.com|as\.me\//i },
  { name: "Square Appointments", re: /squareup\.com\/appointments|square\.site\/book|book\.squareup\.com/i },
  { name: "Setmore", re: /setmore\.com/i },
  { name: "SimplyBook", re: /simplybook\.(me|it)/i },
  { name: "Vagaro", re: /vagaro\.com/i },
  { name: "Mindbody", re: /mindbodyonline\.com|healcode/i },
  { name: "Booksy", re: /booksy\.com/i },
  { name: "Fresha", re: /fresha\.com/i },
  { name: "Zocdoc", re: /zocdoc\.com/i },
  { name: "OpenTable", re: /opentable\.(com|co\.uk)/i },
  { name: "Resy", re: /resy\.com/i },
  { name: "Housecall Pro", re: /housecallpro\.com/i },
  { name: "Jobber", re: /getjobber\.com|clienthub\.getjobber/i },
  { name: "ServiceTitan", re: /servicetitan\.com/i },
  { name: "Cal.com", re: /cal\.com\//i },
  { name: "TidyCal", re: /tidycal\.com/i },
  { name: "YouCanBookMe", re: /youcanbook\.me/i },
  { name: "HubSpot Meetings", re: /meetings\.hubspot\.com/i },
  { name: "Schedulicity", re: /schedulicity\.com/i },
  { name: "Booking form", re: /\b(book online|book now|schedule (an )?appointment|request (an )?appointment)\b/i },
];

export function detectBooking(html: string): string | null {
  return BOOKING_WIDGETS.find((w) => w.re.test(html))?.name ?? null;
}

const SITE_BUILDERS = /^(wordpress|squarespace|wix|shopify|webflow|godaddy|weebly|duda|joomla|drupal|hubspot|framer|jimdo|strikingly|carrd|ghost|bigcommerce|wpengine|wp engine|cloudflare|netlify|vercel|google|yola|site123|showit|zyro|hostinger)\b/i;

/** "Website by Acme Digital" in the footer: the agency and a 0 to 1 confidence. */
export function detectIncumbentAgency(html: string): Observation | null {
  const footerMatch = /<footer\b[\s\S]*?<\/footer\s*>/i.exec(html);
  const region = footerMatch ? footerMatch[0] : html.slice(Math.floor(html.length * 0.8));
  const text = htmlToText(region);
  const re = /\b(website|site|web design|web development|designed|developed|built|crafted|made|powered|website design)\s+(?:and\s+\w+\s+)?(by|with)\s*:?\s*([\w&.'-]+(?:\s+[\w&.'-]+){0,3})/gi;
  let best: Observation | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const verb = m[1].toLowerCase();
    // The credited name is the run of capitalized words right after "by".
    const words: string[] = [];
    for (const w of m[3].split(/\s+/)) {
      if (!/^[A-Z0-9]/.test(w)) break;
      words.push(w);
    }
    const name = words.join(" ").trim().replace(/[.,]+$/, "");
    if (!name) continue;
    if (SITE_BUILDERS.test(name)) continue;
    if (m[2].toLowerCase() === "with") continue; // "made with love", "built with Webflow"
    if (/^(love|care|pride|passion)$/i.test(name)) continue;
    const conf = verb === "powered" ? 0.4 : /website|site|web design|web development|website design/.test(verb) ? 0.85 : 0.65;
    if (!best || conf > (best.num ?? 0)) {
      best = { code: "INCUMBENT_AGENCY", num: conf, text: name.slice(0, 120), evidence: m[0].slice(0, 200) };
    }
  }
  return best;
}

/** The URL of the page that takes enquiries (a contact link, or a form on the page). */
export function detectContactForm(html: string, pageUrl: string, domain: string): Observation | null {
  const links = extractLinks(html, pageUrl);
  const hit = links.find((l) => {
    try {
      const u = new URL(l.href);
      if (!onDomain(u.hostname, domain)) return false;
      return /(^|\/)(contact|contact-us|get-in-touch|enquir|inquir|quote|request-a-quote|free-estimate)/i.test(u.pathname) || /^(contact( us)?|get in touch|request a quote|get a quote|free estimate)$/i.test(l.text.trim());
    } catch {
      return false;
    }
  });
  if (hit) return { code: "CONTACT_FORM_URL", num: 1, text: hit.href.slice(0, 500), evidence: `Link: ${hit.text || hit.href}`.slice(0, 200) };
  const form = /<form\b[\s\S]*?<\/form\s*>/gi;
  for (const f of html.match(form) ?? []) {
    if (/type\s*=\s*["']?email|name\s*=\s*["']?[^"'>]*email/i.test(f) && /<textarea|message/i.test(f)) {
      return { code: "CONTACT_FORM_URL", num: 1, text: pageUrl.slice(0, 500), evidence: "Enquiry form on the page" };
    }
  }
  return null;
}

/* ----------------------------- funding from the company's own words ----------------------------- */

const ACCELERATORS: { name: string; re: RegExp }[] = [
  { name: "Techstars", re: /\btechstars\b/i },
  { name: "500 Global", re: /\b500 (startups|global)\b/i },
  { name: "Antler", re: /\bbacked by antler\b|\bantler (portfolio|residency)\b/i },
  { name: "Entrepreneur First", re: /\bentrepreneur first\b/i },
  { name: "Seedcamp", re: /\bseedcamp\b/i },
  { name: "Plug and Play", re: /\bplug and play (tech center|accelerator)\b/i },
  { name: "MassChallenge", re: /\bmasschallenge\b/i },
  { name: "Alchemist", re: /\balchemist accelerator\b/i },
  { name: "Pioneer", re: /\bpioneer\.app\b/i },
];

export function detectYc(text: string): Observation | null {
  const m = /\b(backed by y\s?combinator|y combinator[- ]backed|\(yc [ws]\d{2}\)|\byc [ws]\d{2}\b|part of y combinator)/i.exec(text);
  return m ? { code: "YC_BACKED", num: 1, text: m[0].slice(0, 60), evidence: text.slice(Math.max(0, m.index - 60), m.index + 100) } : null;
}

export function detectAccelerator(text: string): Observation | null {
  const hit = ACCELERATORS.find((a) => a.re.test(text));
  if (!hit) return null;
  const idx = text.search(hit.re);
  return { code: "ACCELERATOR", num: 1, text: hit.name, evidence: text.slice(Math.max(0, idx - 60), idx + 100) };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The newest date mentioned in a snippet (month+year or ISO), or null. */
export function dateNear(snippet: string): Date | null {
  const dates: Date[] = [];
  for (const m of snippet.matchAll(/\b(\d{4})-(\d{2})(?:-(\d{2}))?\b/g)) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, m[3] ? +m[3] : 1));
    if (!Number.isNaN(d.getTime())) dates.push(d);
  }
  for (const m of snippet.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(?:\d{1,2},?\s+)?(\d{4})\b/gi)) {
    const mi = MONTHS.indexOf(m[1].toLowerCase().slice(0, 3));
    if (mi >= 0) dates.push(new Date(Date.UTC(+m[2], mi, 1)));
  }
  for (const m of snippet.matchAll(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{4})\b/gi)) {
    const mi = MONTHS.indexOf(m[2].toLowerCase().slice(0, 3));
    if (mi >= 0) dates.push(new Date(Date.UTC(+m[3], mi, +m[1])));
  }
  if (dates.length === 0) return null;
  return dates.sort((a, b) => b.getTime() - a.getTime())[0];
}

function amountUsd(n: string, unit: string | undefined): number | null {
  const v = parseFloat(n.replace(/,/g, ""));
  if (!Number.isFinite(v)) return null;
  const u = (unit ?? "").toLowerCase();
  if (u.startsWith("b")) return v * 1e9;
  if (u.startsWith("m")) return v * 1e6;
  if (u.startsWith("k")) return v * 1e3;
  return v;
}

/**
 * "We raised $12M in our Series A" with a date within 18 months of `now`.
 * No date near the claim means no signal (we never assume it is recent).
 */
export function detectFunding(text: string, now = new Date()): Observation | null {
  const re = /\b(?:raised|raises|closed|closes|secured|announc\w+)\s+(?:a\s+|an\s+|our\s+)?\$\s?([\d.,]+)\s*(million|mm|m|billion|bn|b|k|thousand)?\b[^.]{0,60}?\b(pre-seed|seed|series [a-f])\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const snippet = text.slice(Math.max(0, m.index - 200), m.index + m[0].length + 200);
    const when = dateNear(snippet);
    if (!when) continue;
    const ageMonths = (now.getTime() - when.getTime()) / (30.44 * 24 * 3600 * 1000);
    if (ageMonths < -1 || ageMonths > 18) continue;
    const amount = amountUsd(m[1], m[2]);
    return {
      code: "FUNDING_ROUND",
      num: amount,
      text: `${m[3].replace(/\b\w/g, (c) => c.toUpperCase())}, ${when.toISOString().slice(0, 7)}`,
      evidence: m[0].slice(0, 200),
    };
  }
  return null;
}

/* ----------------------------- robots.txt ----------------------------- */

export const AI_CRAWLERS = ["GPTBot", "ClaudeBot", "CCBot", "Google-Extended"];

/** The AI crawlers robots.txt shuts out of the whole site ("Disallow: /"). */
export function blockedAiCrawlers(robots: string): string[] {
  const groups: { agents: string[]; disallowAll: boolean; allowAll: boolean }[] = [];
  let cur: { agents: string[]; disallowAll: boolean; allowAll: boolean } | null = null;
  let lastWasAgent = false;
  for (const rawLine of robots.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], disallowAll: false, allowAll: false };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === "disallow" && value === "/") cur.disallowAll = true;
    if (key === "allow" && value === "/") cur.allowAll = true;
  }
  const out: string[] = [];
  for (const bot of AI_CRAWLERS) {
    const own = groups.filter((g) => g.agents.includes(bot.toLowerCase()));
    if (own.length > 0) {
      if (own.some((g) => g.disallowAll && !g.allowAll)) out.push(bot);
      continue;
    }
    // No group of its own: the * group applies.
    const star = groups.filter((g) => g.agents.includes("*"));
    if (star.some((g) => g.disallowAll && !g.allowAll)) out.push(bot);
  }
  return out;
}

export function sitemapUrlsFromRobots(robots: string): string[] {
  return [...robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]).slice(0, 5);
}

/* ----------------------------- sitemap.xml ----------------------------- */

export interface SitemapEntry {
  loc: string;
  lastmod: Date | null;
}

export function parseSitemap(xml: string): { entries: SitemapEntry[]; children: string[] } {
  const isIndex = /<sitemapindex\b/i.test(xml);
  const entries: SitemapEntry[] = [];
  const children: string[] = [];
  const blockRe = isIndex ? /<sitemap\b[\s\S]*?<\/sitemap>/gi : /<url\b[\s\S]*?<\/url>/gi;
  for (const block of xml.match(blockRe) ?? []) {
    const loc = /<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/i.exec(block)?.[1]?.trim();
    if (!loc) continue;
    if (isIndex) {
      children.push(loc);
      continue;
    }
    const lm = /<lastmod>\s*([^<]+?)\s*<\/lastmod>/i.exec(block)?.[1];
    const d = lm ? new Date(lm) : null;
    entries.push({ loc, lastmod: d && !Number.isNaN(d.getTime()) ? d : null });
  }
  return { entries, children };
}

const BLOG_PATH = /\/(blog|news|articles?|posts?|insights|journal|stories|updates|resources\/blog)(\/|$)/i;

/** Months since the newest blog post, when that is over 12; null otherwise. */
export function blogStaleMonths(entries: SitemapEntry[], now = new Date()): { months: number; newest: Date } | null {
  const pathOf = (loc: string) => {
    try {
      return new URL(loc, "https://x.invalid").pathname;
    } catch {
      return "";
    }
  };
  const posts = entries.filter((e) => e.lastmod && BLOG_PATH.test(pathOf(e.loc)));
  if (posts.length === 0) return null;
  const newest = posts.reduce((a, b) => (a.lastmod!.getTime() > b.lastmod!.getTime() ? a : b)).lastmod!;
  const months = Math.floor((now.getTime() - newest.getTime()) / (30.44 * 24 * 3600 * 1000));
  return months > 12 ? { months, newest } : null;
}

/* ----------------------------- all homepage detectors ----------------------------- */

export function homepageObservations(input: { html: string; headers: Record<string, string>; url: string; domain: string; now?: Date }): Observation[] {
  const { html, headers, url, domain } = input;
  const text = htmlToText(html);
  const out: Observation[] = [];
  const push = (o: Observation | null) => {
    if (o) out.push(o);
  };
  push(detectGoogleAds(html));
  push(detectMetaAds(html));
  push(detectTechStack(html, headers));
  if (!hasSchemaMarkup(html)) out.push({ code: "NO_SCHEMA_MARKUP", num: 1, evidence: "No JSON-LD or microdata on the homepage" });
  if (!detectBooking(html)) out.push({ code: "NO_ONLINE_BOOKING", num: 1, text: "low confidence", evidence: "No booking widget found on the homepage only" });
  push(detectIncumbentAgency(html));
  push(detectContactForm(html, url, domain));
  push(detectYc(text));
  push(detectAccelerator(text));
  push(detectFunding(text, input.now));
  return out;
}
