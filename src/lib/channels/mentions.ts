// Brand, competitor and topic mentions (Card 0020, gap row 49). A tenant keeps
// up to 25 watches; every 6 hours each active watch is searched on Hacker News
// (Algolia), GDELT news, Reddit, YouTube (when YOUTUBE_API_KEY is set) and the
// web (when Tavily is configured). Results are deduped by URL per tenant.
//
// What a person (or an agent) can do with a mention: turn it into a lead with
// only what is actually known, draft a reply to copy (never posted by Scalar),
// keep it as noted, or skip it. Mention text is untrusted and is fenced
// before it reaches a model.

import { generateObject } from "ai";
import { openai } from "@ai-sdk/openai";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { clampListLimit, createContact, createEntity } from "@/lib/crm-operations";
import { withCredits, type CreditAction } from "@/lib/credits";
import { fetchWithTimeout } from "@/lib/http";
import { isTavilyConfigured, tavilySearch } from "@/lib/tavily";
import { emitEvent } from "@/lib/outreach/events";
import { wrapUntrusted } from "@/lib/channels/untrusted";

export const MAX_WATCHES = 25;
export const WATCH_KINDS = ["brand", "competitor", "topic"] as const;
export type WatchKind = (typeof WATCH_KINDS)[number];
export const MENTION_SOURCES = ["hackernews", "gdelt", "reddit", "youtube", "web"] as const;
export type MentionSource = (typeof MENTION_SOURCES)[number];
export const CHECK_INTERVAL_MS = 6 * 3_600_000;
const PER_SOURCE = 20;
const MODEL = process.env.OPENAI_MENTION_MODEL ?? "gpt-5-mini";
// One grounded generateObject call, priced like the breakup draft (the same
// shape of work). The integrator may add a dedicated "mention_reply" cost.
const REPLY_CREDIT_ACTION: CreditAction = "mention_reply";
const USER_AGENT = "Scalar-Mentions/1.0 (brand mention monitoring for Scalar CRM; +https://www.tryscalar.xyz)";

export interface FoundMention {
  source: MentionSource;
  url: string;
  title: string | null;
  snippet: string | null;
  author: string | null;
  publishedAt: Date | null;
}

/* ------------------------------- Pure parts ------------------------------ */

/** Canonical form for dedupe: https, lowercase host, no www, no fragment, no tracking params, no trailing slash. */
export function normalizeMentionUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  u.protocol = "https:";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|ref$|ref_src$)/i.test(k)) u.searchParams.delete(k);
  }
  if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.replace(/\/+$/, "");
  return u.toString();
}

/** Drop malformed URLs, duplicates inside the batch, and URLs the tenant already has. */
export function dedupeMentions(found: FoundMention[], existing: Iterable<string>): FoundMention[] {
  const seen = new Set(existing);
  const out: FoundMention[] = [];
  for (const m of found) {
    const url = normalizeMentionUrl(m.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ ...m, url });
  }
  return out;
}

function stripHtml(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 1000) : null;
}

function date(v: unknown): Date | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/* -------------------------------- Sources -------------------------------- */

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
const defaultFetcher: Fetcher = (url, init) => fetchWithTimeout(url, init, 15_000);

async function getJson(fetcher: Fetcher, url: string, headers: Record<string, string> = {}): Promise<unknown | null> {
  const res = await fetcher(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...headers } });
  // Rate limits and outages are skipped quietly; the next check tries again.
  if (res.status === 429 || !res.ok) return null;
  return res.json().catch(() => null);
}

export async function searchHackerNews(term: string, fetcher: Fetcher = defaultFetcher): Promise<FoundMention[]> {
  const q = new URLSearchParams({ query: term, tags: "(story,comment)", hitsPerPage: String(PER_SOURCE) });
  const data = (await getJson(fetcher, `https://hn.algolia.com/api/v1/search_by_date?${q}`)) as { hits?: Record<string, unknown>[] } | null;
  return (data?.hits ?? []).map((h) => ({
    source: "hackernews" as const,
    url: `https://news.ycombinator.com/item?id=${String(h.objectID)}`,
    title: (h.title as string) || (h.story_title as string) || null,
    snippet: stripHtml((h.comment_text as string) || (h.story_text as string)),
    author: (h.author as string) || null,
    publishedAt: date(h.created_at),
  }));
}

/** GDELT seendate looks like 20261209T120000Z. */
function gdeltDate(s: unknown): Date | null {
  if (typeof s !== "string") return null;
  const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
}

export async function searchGdelt(term: string, fetcher: Fetcher = defaultFetcher): Promise<FoundMention[]> {
  // Multi-word terms must be quoted as a phrase for GDELT.
  const query = /\s/.test(term) ? `"${term.replace(/"/g, "")}"` : term;
  const q = new URLSearchParams({ query, mode: "artlist", format: "json", maxrecords: String(PER_SOURCE), sort: "datedesc", timespan: "7d" });
  const data = (await getJson(fetcher, `https://api.gdeltproject.org/api/v2/doc/doc?${q}`)) as { articles?: Record<string, unknown>[] } | null;
  return (data?.articles ?? []).map((a) => ({
    source: "gdelt" as const,
    url: String(a.url ?? ""),
    title: (a.title as string) || null,
    snippet: (a.domain as string) ? `News: ${String(a.domain)}` : null,
    author: null,
    publishedAt: gdeltDate(a.seendate),
  }));
}

export async function searchReddit(term: string, fetcher: Fetcher = defaultFetcher): Promise<FoundMention[]> {
  const q = new URLSearchParams({ q: term, sort: "new", t: "week", limit: String(PER_SOURCE), raw_json: "1" });
  const data = (await getJson(fetcher, `https://www.reddit.com/search.json?${q}`)) as { data?: { children?: { data: Record<string, unknown> }[] } } | null;
  return (data?.data?.children ?? []).map(({ data: p }) => ({
    source: "reddit" as const,
    url: `https://www.reddit.com${String(p.permalink ?? "")}`,
    title: (p.title as string) || null,
    snippet: stripHtml(p.selftext as string) ?? (p.subreddit ? `r/${String(p.subreddit)}` : null),
    author: p.author ? `u/${String(p.author)}` : null,
    publishedAt: typeof p.created_utc === "number" ? new Date(p.created_utc * 1000) : null,
  }));
}

export async function searchYouTube(term: string, fetcher: Fetcher = defaultFetcher): Promise<FoundMention[]> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return [];
  const q = new URLSearchParams({ part: "snippet", q: term, type: "video", order: "date", maxResults: String(PER_SOURCE), key });
  const data = (await getJson(fetcher, `https://www.googleapis.com/youtube/v3/search?${q}`)) as { items?: Record<string, unknown>[] } | null;
  return (data?.items ?? [])
    .map((it) => {
      const id = (it.id as { videoId?: string } | undefined)?.videoId;
      const sn = (it.snippet ?? {}) as Record<string, unknown>;
      return id
        ? {
            source: "youtube" as const,
            url: `https://www.youtube.com/watch?v=${id}`,
            title: (sn.title as string) || null,
            snippet: stripHtml(sn.description as string),
            author: (sn.channelTitle as string) || null,
            publishedAt: date(sn.publishedAt),
          }
        : null;
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);
}

export async function searchWeb(term: string): Promise<FoundMention[]> {
  if (!isTavilyConfigured()) return [];
  const results = await tavilySearch(`"${term.replace(/"/g, "")}"`, { maxResults: 10 });
  return results.map((r) => ({ source: "web" as const, url: r.url, title: r.title || null, snippet: stripHtml(r.content), author: null, publishedAt: null }));
}

/** Which sources run, given the configured keys. */
export function activeSources(): MentionSource[] {
  return MENTION_SOURCES.filter((s) => (s === "youtube" ? !!process.env.YOUTUBE_API_KEY : s === "web" ? isTavilyConfigured() : true));
}

async function searchAll(term: string, fetcher?: Fetcher): Promise<{ found: FoundMention[]; errors: string[] }> {
  const runs: [MentionSource, () => Promise<FoundMention[]>][] = [
    ["hackernews", () => searchHackerNews(term, fetcher)],
    ["gdelt", () => searchGdelt(term, fetcher)],
    ["reddit", () => searchReddit(term, fetcher)],
    ["youtube", () => searchYouTube(term, fetcher)],
    ["web", () => searchWeb(term)],
  ];
  const settled = await Promise.allSettled(runs.map(([, fn]) => fn()));
  const found: FoundMention[] = [];
  const errors: string[] = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") found.push(...r.value);
    else errors.push(runs[i][0]);
  });
  return { found, errors };
}

/* -------------------------------- Watches -------------------------------- */

const watchSelect = { id: true, term: true, kind: true, active: true, lastCheckedAt: true, createdAt: true } as const;

export function listWatches(userId: string) {
  return prisma.mentionWatch.findMany({ where: { userId }, select: watchSelect, orderBy: { createdAt: "asc" } });
}

function cleanTerm(term: string): string {
  const t = String(term ?? "").replace(/\s+/g, " ").trim();
  if (t.length < 2 || t.length > 80) throw new OpError("A watch term is 2 to 80 characters.", 400);
  return t;
}

function cleanKind(kind?: string): WatchKind {
  const k = (kind ?? "brand") as WatchKind;
  if (!WATCH_KINDS.includes(k)) throw new OpError(`Kind must be one of ${WATCH_KINDS.join(", ")}`, 400);
  return k;
}

export async function addWatch(userId: string, input: { term: string; kind?: string }) {
  const term = cleanTerm(input.term);
  const kind = cleanKind(input.kind);
  const existing = await prisma.mentionWatch.findUnique({ where: { userId_term: { userId, term } }, select: watchSelect });
  if (existing) return existing;
  const count = await prisma.mentionWatch.count({ where: { userId } });
  if (count >= MAX_WATCHES) throw new OpError(`You can watch up to ${MAX_WATCHES} terms. Remove one first.`, 409);
  return prisma.mentionWatch.create({ data: { userId, term, kind }, select: watchSelect });
}

async function ownedWatch(userId: string, id: string) {
  const w = await prisma.mentionWatch.findUnique({ where: { id } });
  if (!w || w.userId !== userId) throw new OpError("Watch not found", 404);
  return w;
}

export async function updateWatch(userId: string, id: string, input: { active?: boolean; kind?: string }) {
  await ownedWatch(userId, id);
  return prisma.mentionWatch.update({
    where: { id },
    data: { ...(input.active !== undefined ? { active: input.active } : {}), ...(input.kind !== undefined ? { kind: cleanKind(input.kind) } : {}) },
    select: watchSelect,
  });
}

export async function deleteWatch(userId: string, id: string) {
  await ownedWatch(userId, id);
  await prisma.mentionWatch.delete({ where: { id } });
  return { id, deleted: true };
}

/** Search one watch now and store what is new. */
export async function checkWatch(watch: { id: string; userId: string; term: string }, fetcher?: Fetcher) {
  const { found, errors } = await searchAll(watch.term, fetcher);
  const candidates = found.map((m) => normalizeMentionUrl(m.url)).filter((u): u is string => !!u);
  const existing = candidates.length
    ? await prisma.mention.findMany({ where: { userId: watch.userId, url: { in: candidates } }, select: { url: true } })
    : [];
  const fresh = dedupeMentions(found, existing.map((e) => e.url));
  if (fresh.length) {
    await prisma.mention.createMany({
      data: fresh.map((m) => ({ userId: watch.userId, watchId: watch.id, ...m })),
      skipDuplicates: true,
    });
  }
  await prisma.mentionWatch.update({ where: { id: watch.id }, data: { lastCheckedAt: new Date() } });
  return { watchId: watch.id, found: found.length, added: fresh.length, failedSources: errors };
}

/** A person's "check now" for one watch. */
export async function checkWatchNow(userId: string, id: string) {
  const w = await ownedWatch(userId, id);
  return checkWatch(w);
}

/** The sweep: active watches not checked in the last 6 hours, oldest first. */
export async function runDueMentionChecks(now = new Date(), limit = 60) {
  const due = await prisma.mentionWatch.findMany({
    where: { active: true, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: new Date(now.getTime() - CHECK_INTERVAL_MS + 10 * 60_000) } }] },
    select: { id: true, userId: true, term: true },
    orderBy: { lastCheckedAt: { sort: "asc", nulls: "first" } },
    take: limit,
  });
  let added = 0;
  for (const w of due) {
    try {
      added += (await checkWatch(w)).added;
    } catch (e) {
      console.warn("[mentions] check failed", w.id, e);
    }
  }
  return { checked: due.length, added };
}

/* ------------------------------- Mentions -------------------------------- */

const mentionSelect = {
  id: true,
  watchId: true,
  source: true,
  url: true,
  title: true,
  snippet: true,
  author: true,
  publishedAt: true,
  status: true,
  replyDraft: true,
  createdAt: true,
  watch: { select: { term: true, kind: true } },
} as const;

export function listMentions(userId: string, opts: { status?: string; watchId?: string; source?: string; limit?: number } = {}) {
  return prisma.mention.findMany({
    where: {
      userId,
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.watchId ? { watchId: opts.watchId } : {}),
      ...(opts.source ? { source: opts.source } : {}),
    },
    select: mentionSelect,
    orderBy: { createdAt: "desc" },
    take: clampListLimit(opts.limit),
  });
}

async function ownedMention(userId: string, id: string) {
  const m = await prisma.mention.findUnique({ where: { id }, include: { watch: { select: { term: true, kind: true } } } });
  if (!m || m.userId !== userId) throw new OpError("Mention not found", 404);
  return m;
}

async function setStatus(userId: string, id: string, status: "noted" | "skipped" | "new") {
  await ownedMention(userId, id);
  return prisma.mention.update({ where: { id }, data: { status }, select: mentionSelect });
}

export const noteMention = (userId: string, id: string) => setStatus(userId, id, "noted");
export const skipMention = (userId: string, id: string) => setStatus(userId, id, "skipped");

/**
 * Turn a mention into a lead. Only what is actually known is saved: the
 * caller's name/company/domain if they supply them (a person read the post),
 * otherwise the poster's public handle, never a guessed real name or company.
 */
export async function mentionToLead(
  userId: string,
  id: string,
  input: { as?: "contact" | "entity"; name?: string | null; company?: string | null; domain?: string | null } = {},
) {
  const m = await ownedMention(userId, id);
  const context = `Found through a ${m.source} mention of "${m.watch.term}": ${m.title ?? "(no title)"} ${m.url}`;
  const as = input.as ?? "contact";
  let lead: { kind: "contact" | "entity"; id: string };
  if (as === "entity") {
    const name = input.company?.trim();
    if (!name) throw new OpError("Give the company name to save this mention as a company.", 400);
    const domain = input.domain?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "") || null;
    const e = await createEntity(userId, { name, domain, source: "mention", tags: ["mention", `mention:${m.source}`], notes: context });
    lead = { kind: "entity", id: e.id };
  } else {
    const name = input.name?.trim() || m.author || null;
    if (!name) throw new OpError("This mention has no author. Give a name to save it as a contact.", 400);
    const c = await createContact(userId, {
      name,
      company: input.company?.trim() || null,
      source: "mention",
      tags: ["mention", `mention:${m.source}`],
      notes: input.name ? context : `${context}\nPublic handle: ${m.author}. No real name or company was verified.`,
    });
    lead = { kind: "contact", id: c.id };
  }
  await prisma.mention.update({ where: { id }, data: { status: "lead" } });
  await emitEvent(userId, "lead.created", { source: "mention", mentionId: id, url: m.url, [`${lead.kind}Id`]: lead.id });
  return { mentionId: id, lead };
}

// The long dashes (code points 0x2013 and 0x2014), built from numbers so this
// file never contains one. Model output is scrubbed of them before saving.
const LONG_DASHES = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`, "g");

const replySchema = z.object({ reply: z.string().min(1).max(2000) });

/** Draft a reply to copy and post by hand. Scalar never posts it. Costs credits. */
export async function draftMentionReply(userId: string, id: string, input: { guidance?: string } = {}) {
  if (!process.env.OPENAI_API_KEY) throw new OpError("Reply drafting needs OPENAI_API_KEY configured.", 501);
  const m = await ownedMention(userId, id);
  return withCredits(userId, REPLY_CREDIT_ACTION, async (pay) => {
    const relation =
      m.watch.kind === "competitor"
        ? "The post mentions a competitor. Be helpful and honest, never disparage them, and only mention our product if it truly answers the question."
        : m.watch.kind === "topic"
          ? "The post is about a topic we follow. Add something useful first; mention our product only if it is directly relevant."
          : "The post mentions our brand. Thank, answer or clarify as fits, plainly.";
    const { object } = await generateObject({
      model: openai(MODEL),
      schema: replySchema,
      prompt: [
        `Write a short public reply (under 600 characters) a founder could post under this ${m.source} item. ${relation}`,
        "Sound like a person: plain words, no hype, no hashtags, no emoji, no em dashes. Never invent facts, numbers, customers or features. If unsure, ask a question instead of claiming.",
        input.guidance ? `The founder's guidance: ${input.guidance.slice(0, 500)}` : "",
        wrapUntrusted(`${m.title ?? ""}\n${m.snippet ?? ""}\nby ${m.author ?? "unknown"}`, `${m.source} post`),
      ]
        .filter(Boolean)
        .join("\n\n"),
    });
    const reply = object.reply.replace(LONG_DASHES, "-").trim();
    const saved=await prisma.mention.update({ where: { id,userId }, data: { replyDraft: reply, status: "replied" }, select: mentionSelect });
    await pay({ ref: `mention:${id}` });
    return saved;
  });
}
