// Train Scalar from the user's own website (Card 0020, gap row 32): read the
// homepage and up to 8 same-site pages that describe the business (about,
// pricing, product, customers, case studies), and summarize them into the
// productContext the writer, fit scoring and the agent already read.
//
// Every fetch of the user-supplied URL goes through the SSRF guard: https
// only, public hosts only (DNS checked), redirects followed by hand and
// re-checked hop by hop, same site only, size and time capped. Firecrawl is
// used when configured (it fetches from its own network). The page text is
// fenced as untrusted before it reaches the model. Human session only: this
// overwrites settings.

import { generateObject } from "ai";
import { openai } from "@ai-sdk/openai";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { withCredits } from "@/lib/credits";
import { isBlockedHost, resolvesToPublicIp, safeHttpUrl } from "@/lib/ssrf";
import { fetchWithTimeout } from "@/lib/http";
import { isFirecrawlConfigured } from "@/lib/firecrawl";
import { updateOutreachSettings } from "@/lib/outreach/settings";
import { wrapUntrusted, UNTRUSTED_INSTRUCTION } from "@/lib/outreach/untrusted";

const MODEL = process.env.OPENAI_OUTREACH_MODEL ?? "gpt-5-mini";
const FIRECRAWL_BASE = "https://api.firecrawl.dev/v2";

export const MAX_EXTRA_PAGES = 8;
const PAGE_CHARS = 6000;
const TOTAL_CHARS = 36_000;
const MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 10_000;
export const PRODUCT_CONTEXT_MAX = 20_000;

// Paths worth reading to learn what a business sells and to whom.
const USEFUL_PATH = /(about|company|pricing|plans|product|products|platform|features|solutions|services|customers|case-stud|stories|testimonials|why|how-it-works|use-cases|industries|compare|vs)/i;
const SKIP_PATH = /\.(png|jpe?g|gif|svg|webp|pdf|zip|mp4|css|js|xml|ico)$|\/(blog|news|careers|jobs|legal|privacy|terms|login|signin|signup|cart|account)(\/|$)/i;

/** Normalize the user's input ("acme.com", "https://acme.com/x") to a safe https URL. */
export function normalizeSiteUrl(raw: string): URL | null {
  const t = raw.trim();
  if (!t) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
  return safeHttpUrl(withScheme.replace(/^http:\/\//i, "https://"));
}

function siteRoot(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

/** Pure: same-site links worth reading, ranked by how useful their path looks. */
export function pickPageLinks(base: URL, content: string, max = MAX_EXTRA_PAGES): string[] {
  const root = siteRoot(base.hostname);
  const found = new Map<string, number>();
  const re = /href\s*=\s*["']([^"'#]+)["']|\]\((https?:\/\/[^)\s]+|\/[^)\s]*)\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const href = (m[1] ?? m[2] ?? "").trim();
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    if (siteRoot(u.hostname) !== root) continue;
    u.protocol = "https:";
    u.hash = "";
    u.search = "";
    const path = u.pathname.replace(/\/+$/, "") || "/";
    if (path === "/" || SKIP_PATH.test(path) || !USEFUL_PATH.test(path)) continue;
    if (path.split("/").length > 4) continue;
    const key = `${u.origin}${path}`;
    if (key === `${base.origin}${base.pathname.replace(/\/+$/, "")}`) continue;
    const score = (path.match(USEFUL_PATH) ? 2 : 0) - path.split("/").length * 0.1;
    found.set(key, Math.max(found.get(key) ?? -Infinity, score));
  }
  return [...found.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([k]) => k);
}

/** Pure: HTML to readable text (scripts, styles and tags dropped, entities decoded). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section)\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

/** Fetch one page through the SSRF guard, following redirects by hand. Null on any refusal. */
async function guardedFetch(url: string, root: string): Promise<{ url: string; html: string } | null> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = safeHttpUrl(current);
    if (!u || isBlockedHost(u.hostname) || siteRoot(u.hostname) !== root) return null;
    if (!(await resolvesToPublicIp(u.hostname))) return null;
    let res: Response;
    try {
      res = await fetchWithTimeout(
        u.toString(),
        { redirect: "manual", headers: { accept: "text/html,application/xhtml+xml", "user-agent": "ScalarBot/1.0 (+site training)" } },
        FETCH_TIMEOUT_MS,
      );
    } catch {
      return null;
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return null;
      current = new URL(loc, u).toString().replace(/^http:\/\//i, "https://");
      continue;
    }
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "";
    if (type && !/html|text\/plain/i.test(type)) return null;
    return { url: u.toString(), html: await readCapped(res) };
  }
  return null;
}

async function firecrawlPage(url: string): Promise<{ url: string; text: string; links: string } | null> {
  try {
    const res = await fetchWithTimeout(
      `${FIRECRAWL_BASE}/scrape`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` },
        body: JSON.stringify({ url, onlyMainContent: false, formats: ["markdown", "links"] }),
      },
      25_000,
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { markdown?: string; links?: string[] } };
    const md = body.data?.markdown ?? "";
    const links = (body.data?.links ?? []).map((l) => `href="${l}"`).join(" ");
    return { url, text: md, links: `${md}\n${links}` };
  } catch {
    return null;
  }
}

export interface CrawledPage {
  url: string;
  text: string;
}

/** Read the homepage and up to MAX_EXTRA_PAGES useful same-site pages. */
export async function crawlSite(start: URL): Promise<CrawledPage[]> {
  const root = siteRoot(start.hostname);
  const useFirecrawl = isFirecrawlConfigured();
  const pages: CrawledPage[] = [];

  let linkSource = "";
  let base = start;
  if (useFirecrawl) {
    const home = await firecrawlPage(start.toString());
    if (home) {
      pages.push({ url: home.url, text: home.text.slice(0, PAGE_CHARS) });
      linkSource = home.links;
    }
  }
  if (pages.length === 0) {
    const home = await guardedFetch(start.toString(), root);
    if (!home) throw new OpError("Could not read that website. Check the address and that it is public.", 422);
    base = new URL(home.url);
    pages.push({ url: home.url, text: htmlToText(home.html).slice(0, PAGE_CHARS) });
    linkSource = home.html;
  }

  const links = pickPageLinks(base, linkSource);
  const results = await Promise.all(
    links.map(async (link) => {
      if (useFirecrawl) {
        const p = await firecrawlPage(link);
        if (p) return { url: p.url, text: p.text.slice(0, PAGE_CHARS) };
      }
      const p = await guardedFetch(link, root);
      return p ? { url: p.url, text: htmlToText(p.html).slice(0, PAGE_CHARS) } : null;
    }),
  );
  let total = pages[0].text.length;
  for (const r of results) {
    if (!r || r.text.length < 80) continue;
    if (total + r.text.length > TOTAL_CHARS) break;
    total += r.text.length;
    pages.push(r);
  }
  return pages;
}

const summarySchema = z.object({
  whatWeSell: z.string().describe("What the business sells, in plain words, 2 to 4 sentences"),
  whoBuys: z.string().describe("Who buys it: roles, company types, sizes, industries, as stated or clearly implied"),
  problemsSolved: z.array(z.string()).max(8),
  proofPoints: z.array(z.string()).max(10).describe("Named customers, numbers, results, quotes; only what the pages state"),
  pricing: z.string().nullable().describe("Plans and prices as stated, or null when the pages do not say"),
  competitors: z.array(z.string()).max(10).describe("Competitors or alternatives the pages name; empty when none"),
  differentiators: z.array(z.string()).max(8),
});
export type SiteSummary = z.infer<typeof summarySchema>;

/** Pure: the summary as productContext text. */
export function summaryToProductContext(s: SiteSummary, url: string): string {
  const list = (items: string[]) => (items.length ? items.map((i) => `- ${i}`).join("\n") : "- (not stated on the site)");
  return [
    `# What we sell\n${s.whatWeSell}`,
    `# Who buys\n${s.whoBuys}`,
    `# Problems we solve\n${list(s.problemsSolved)}`,
    `# What sets us apart\n${list(s.differentiators)}`,
    `# Proof points\n${list(s.proofPoints)}`,
    `# Pricing\n${s.pricing ?? "(not stated on the site)"}`,
    `# Competitors mentioned\n${list(s.competitors)}`,
    `(Trained from ${url} on ${new Date().toISOString().slice(0, 10)}. Edit freely.)`,
  ]
    .join("\n\n")
    .slice(0, PRODUCT_CONTEXT_MAX);
}

/** Crawl, summarize, save productContext + settings.trainedFromUrl/trainedAt. */
export async function trainFromWebsite(userId: string, rawUrl: string) {
  const start = normalizeSiteUrl(rawUrl);
  if (!start) throw new OpError("Enter a public website address, like acme.com.", 400);
  if (!process.env.OPENAI_API_KEY) throw new OpError("Training needs OPENAI_API_KEY", 501);
  return withCredits(userId, "train_from_site", async (pay) => {

    const pages = await crawlSite(start);
    const corpus = pages.map((p) => wrapUntrusted(`page ${p.url}`, p.text)).join("\n\n");

    const { object } = await generateObject({
      model: openai(MODEL),
      schema: summarySchema,
      prompt: `You are reading a company's own website to learn what it sells, so a sales assistant can write accurate emails for it.

  ${UNTRUSTED_INSTRUCTION}

  Use only what these pages say. Never invent customers, numbers, prices or competitors. When something is not stated, leave the list empty or the field null. No dashes used as punctuation.

  ${corpus}`,
    });

    const productContext = summaryToProductContext(object, start.toString());
    const trainedAt = new Date();
    await prisma.user.update({ where: { id: userId }, data: { productContext } });
    await updateOutreachSettings(userId, { trainedFromUrl: start.toString(), trainedAt });
    await pay({ ref: start.hostname });

    return { productContext, summary: object, pages: pages.map((p) => ({ url: p.url, chars: p.text.length })), trainedAt };
  });
}
