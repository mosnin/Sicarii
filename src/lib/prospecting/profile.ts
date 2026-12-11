// The free website profile: homepage, robots.txt, sitemap.xml and any public
// job board the site links to. No model, no paid provider. Records only the
// signals the tenant confirmed (OutreachSettings.confirmedSignals).
//
// Re-profiled after 90 days (Entity.profiledAt). An unreachable site is
// retried after 7 days; a bot-challenge page is recorded as "challenged"
// (not "unreachable") and retried after 30.

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { FEED_CAP_BYTES, safeGet } from "@/lib/prospecting/fetch";
import { extractLinks, onDomain } from "@/lib/prospecting/html";
import { entityDomain } from "@/lib/prospecting/people";
import {
  blockedAiCrawlers,
  blogStaleMonths,
  homepageObservations,
  parseSitemap,
  sitemapUrlsFromRobots,
  type Observation,
} from "@/lib/prospecting/signals";
import { attributableBoards, DEFAULT_HIRING_TITLES, feedUrl, findAtsBoards, matchHiringTitle, parseFeed, type AtsBoard } from "@/lib/prospecting/ats";
import { isActive, newestSignals, signalKey } from "@/lib/prospecting/signal-store";
import { recomputeFit } from "@/lib/prospecting/fit-score";

export const REPROFILE_AFTER_DAYS = 90;
const DAY = 24 * 3600 * 1000;
const MAX_SITEMAP_URLS = 50_000;

type ProfileStatus = "ok" | "challenged" | "unreachable" | "off_domain";

const HOMEPAGE_CODES = ["RUNNING_GOOGLE_ADS", "RUNNING_META_ADS", "TECH_STACK", "NO_SCHEMA_MARKUP", "NO_ONLINE_BOOKING", "INCUMBENT_AGENCY", "CONTACT_FORM_URL", "YC_BACKED", "ACCELERATOR", "FUNDING_ROUND"];
const CAREERS_LINK = /(^|\/)(careers?|jobs|join(-us)?|work-with-us|hiring|open-positions)(\/|$)/i;

async function sitemapObservations(domain: string, robots: string | null, now: Date): Promise<Observation[] | null> {
  const candidates = robots ? sitemapUrlsFromRobots(robots) : [];
  if (candidates.length === 0) candidates.push(`https://${domain}/sitemap.xml`);
  let entries: ReturnType<typeof parseSitemap>["entries"] = [];
  let fetched = false;
  for (const url of candidates.slice(0, 2)) {
    const res = await safeGet(url, { accept: "application/xml,text/xml,*/*" });
    if (!res.ok || !onDomain(new URL(res.url).hostname, domain)) continue;
    fetched = true;
    const parsed = parseSitemap(res.body);
    entries = entries.concat(parsed.entries);
    for (const child of parsed.children.slice(0, 5)) {
      if (entries.length >= MAX_SITEMAP_URLS) break;
      const c = await safeGet(child, { accept: "application/xml,text/xml,*/*" });
      if (c.ok && onDomain(new URL(c.url).hostname, domain)) entries = entries.concat(parseSitemap(c.body).entries);
    }
    if (entries.length > 0) break;
  }
  if (!fetched) return null;
  const out: Observation[] = [];
  const unique = new Set(entries.map((e) => e.loc)).size;
  if (unique > 0) out.push({ code: "SITE_PAGE_COUNT", num: Math.min(unique, MAX_SITEMAP_URLS), evidence: "sitemap.xml" });
  const stale = blogStaleMonths(entries, now);
  if (stale) out.push({ code: "BLOG_STALE", num: stale.months, text: `Newest post ${stale.newest.toISOString().slice(0, 10)}`, evidence: "sitemap.xml lastmod" });
  return out;
}

async function careersObservations(homeHtml: string, homeUrl: string, domain: string, hiringTitles: string[]): Promise<Observation[]> {
  // The attribution rule is per page: a page linking 3+ different boards
  // credits nobody.
  const boards = new Map<string, AtsBoard>();
  const addFrom = (html: string) => {
    for (const b of attributableBoards(findAtsBoards(html))) boards.set(`${b.provider}:${b.slug}`, b);
  };
  addFrom(homeHtml);
  const careers = extractLinks(homeHtml, homeUrl).find((l) => {
    try {
      const u = new URL(l.href);
      return onDomain(u.hostname, domain) && CAREERS_LINK.test(u.pathname);
    } catch {
      return false;
    }
  });
  if (careers) {
    const page = await safeGet(careers.href);
    if (page.ok && onDomain(new URL(page.url).hostname, domain)) addFrom(page.body);
  }
  if (boards.size === 0) return [];

  const titles: string[] = [];
  let anyFeed = false;
  for (const b of [...boards.values()].slice(0, 2)) {
    const res = await safeGet(feedUrl(b), { capBytes: FEED_CAP_BYTES, accept: "application/json", timeoutMs: 15_000 });
    if (!res.ok || res.truncated) continue;
    let json: unknown;
    try {
      json = JSON.parse(res.body);
    } catch {
      continue;
    }
    anyFeed = true;
    for (const p of parseFeed(b.provider, json)) titles.push(p.title);
  }
  if (!anyFeed) return [];
  const out: Observation[] = [{ code: "OPEN_ROLES", num: titles.length, evidence: [...boards.values()].map((b) => `${b.provider}:${b.slug}`).join(", ") }];
  const seen = new Set<string>();
  for (const t of titles) {
    const m = matchHiringTitle(t, hiringTitles);
    if (!m || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push({ code: "HIRING_ROLE", num: 1, text: t, evidence: `Matches "${m}"` });
  }
  return out;
}

/**
 * Write observations for the confirmed codes that were evaluated this run.
 * A signal seen before but gone now gets one num 0 row ("no longer seen").
 */
async function recordObservations(userId: string, entityId: string, evaluated: Set<string>, observed: Observation[], confirmed: Set<string>, now: Date) {
  const previous = await newestSignals(userId, entityId);
  const rows: Prisma.EntitySignalCreateManyInput[] = [];
  const observedKeys = new Set<string>();
  for (const o of observed) {
    if (!confirmed.has(o.code)) continue;
    observedKeys.add(signalKey(o.code, o.text ?? null));
    rows.push({ userId, entityId, code: o.code, num: o.num, text: o.text ?? null, evidence: o.evidence ?? null, source: "profile", observedAt: now });
  }
  for (const p of previous) {
    if (!confirmed.has(p.code) || !evaluated.has(p.code) || !isActive(p)) continue;
    if (observedKeys.has(signalKey(p.code, p.text))) continue;
    rows.push({ userId, entityId, code: p.code, num: 0, text: p.text, evidence: "No longer seen", source: "profile", observedAt: now });
  }
  if (rows.length) await prisma.entitySignal.createMany({ data: rows });
  return rows;
}

/** Profile one entity's website for free signals. */
export async function profileEntity(userId: string, entityId: string, opts: { force?: boolean; hiringTitles?: string[] } = {}) {
  const entity = await prisma.entity.findUnique({ where: { id: entityId }, select: { id: true, userId: true, name: true, domain: true, website: true, profiledAt: true, enrichment: true } });
  if (!entity || entity.userId !== userId) throw new OpError("Entity not found", 404);
  const domain = entityDomain(entity);
  if (!domain) throw new OpError("This company has no website or domain to profile.", 400);
  const settings = await getOutreachSettings(userId);
  const confirmed = new Set(settings.confirmedSignals);
  if (confirmed.size === 0) throw new OpError("No signals are confirmed yet. Confirm which signals to collect in Settings first.", 409);

  const now = new Date();
  if (!opts.force && entity.profiledAt && now.getTime() - entity.profiledAt.getTime() < REPROFILE_AFTER_DAYS * DAY) {
    return { entityId, status: "fresh" as const, profiledAt: entity.profiledAt, recorded: 0, message: `Profiled within the last ${REPROFILE_AFTER_DAYS} days.` };
  }

  const enrichment: Record<string, unknown> =
    entity.enrichment && typeof entity.enrichment === "object" && !Array.isArray(entity.enrichment) ? { ...(entity.enrichment as Record<string, unknown>) } : {};
  const finish = async (status: ProfileStatus, retryDays: number) => {
    enrichment.profile = { status, at: now.toISOString(), domain };
    // profiledAt drives the re-profile clock: back-date it so failures retry sooner.
    const profiledAt = new Date(now.getTime() - (REPROFILE_AFTER_DAYS - retryDays) * DAY);
    await prisma.entity.update({ where: { id: entityId }, data: { profiledAt, enrichment: enrichment as Prisma.InputJsonValue } });
    return profiledAt;
  };

  const home = await safeGet(`https://${domain}/`);
  if (!home.ok) {
    const status: ProfileStatus = home.reason === "challenged" ? "challenged" : "unreachable";
    await finish(status, status === "challenged" ? 30 : 7);
    return { entityId, status, recorded: 0, signals: [] };
  }
  if (!onDomain(new URL(home.url).hostname, domain)) {
    await finish("off_domain", 30);
    return { entityId, status: "off_domain" as const, recorded: 0, signals: [], message: `The site redirects to ${new URL(home.url).hostname}.` };
  }

  const evaluated = new Set<string>(HOMEPAGE_CODES);
  const observed: Observation[] = homepageObservations({ html: home.body, headers: home.headers, url: home.url, domain, now });

  const robotsRes = await safeGet(`https://${domain}/robots.txt`, { accept: "text/plain,*/*", capBytes: 512 * 1024 });
  let robots: string | null = null;
  if (robotsRes.ok && !/<html/i.test(robotsRes.body.slice(0, 500))) robots = robotsRes.body;
  if (robotsRes.ok || (robotsRes.reason === "http_error" && robotsRes.status === 404)) {
    evaluated.add("BLOCKS_AI_CRAWLERS");
    const blocked = robots ? blockedAiCrawlers(robots) : [];
    if (blocked.length) observed.push({ code: "BLOCKS_AI_CRAWLERS", num: blocked.length, text: blocked.join(", "), evidence: "robots.txt Disallow: /" });
  }

  if (confirmed.has("SITE_PAGE_COUNT") || confirmed.has("BLOG_STALE")) {
    const sm = await sitemapObservations(domain, robots, now);
    if (sm) {
      evaluated.add("SITE_PAGE_COUNT");
      evaluated.add("BLOG_STALE");
      observed.push(...sm);
    }
  }

  if (confirmed.has("HIRING_ROLE") || confirmed.has("OPEN_ROLES")) {
    evaluated.add("HIRING_ROLE");
    evaluated.add("OPEN_ROLES");
    observed.push(...(await careersObservations(home.body, home.url, domain, opts.hiringTitles?.length ? opts.hiringTitles : DEFAULT_HIRING_TITLES)));
  }

  const rows = await recordObservations(userId, entityId, evaluated, observed, confirmed, now);
  const profiledAt = await finish("ok", REPROFILE_AFTER_DAYS);
  const fit = await recomputeFit(userId, entityId).catch(() => null);
  return {
    entityId,
    status: "ok" as const,
    profiledAt,
    recorded: rows.length,
    signals: rows.map((r) => ({ code: r.code, num: r.num ?? null, text: r.text ?? null })),
    fitScore: fit?.fitScore ?? null,
  };
}

/** Entities due for a profile (never profiled, or older than 90 days). */
export async function dueForProfile(userId: string, limit: number) {
  const cutoff = new Date(Date.now() - REPROFILE_AFTER_DAYS * DAY);
  return prisma.entity.findMany({
    where: {
      userId,
      status: { not: "ARCHIVED" },
      OR: [{ domain: { not: null } }, { website: { not: null } }],
      AND: [{ OR: [{ profiledAt: null }, { profiledAt: { lt: cutoff } }] }],
    },
    orderBy: [{ profiledAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }],
    select: { id: true },
    take: limit,
  });
}
