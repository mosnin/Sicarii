// The Numbers page API (Card 0020, gap row 57). One read for a date range,
// optionally narrowed to a campaign or an inbox:
//   series     daily found / emailed / replied / meetings
//   funnel     found -> verified email -> emailed -> replied -> interested -> meeting -> won
//   byCampaign and byMailbox breakdowns
//   usage      credits spent per day and per action (CreditLedger)
// Every query is grouped in Postgres, scoped by userId, and parameterized.
// Days are counted in the caller's time zone (default UTC).
//
// Funnel stages count distinct people with that event inside the range, so it
// reads as "this period's activity", not a strict cohort; a stage can exceed
// the one before it when earlier steps happened before the range.

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";

const MAX_RANGE_DAYS = 366;
const NON_REPLY_INTENTS = ["bounce", "auto_reply", "ooo"];
const INTERESTED_INTENTS = ["interested", "accepted_offer"];

export const FUNNEL_STAGES = ["found", "verified_email", "emailed", "replied", "interested", "meeting", "won"] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export interface DayPoint {
  day: string; // YYYY-MM-DD in the requested zone
  found: number;
  emailed: number;
  replied: number;
  meetings: number;
}

/* ------------------------------- Pure parts ------------------------------ */

export function computeFunnel(counts: Partial<Record<FunnelStage, number>>) {
  const top = Math.max(0, counts.found ?? 0);
  let prev: number | null = null;
  return FUNNEL_STAGES.map((stage) => {
    const count = Math.max(0, Math.trunc(counts[stage] ?? 0));
    const fromPrevious = prev === null ? null : prev > 0 ? round(count / prev) : null;
    const fromTop = top > 0 ? round(count / top) : null;
    prev = count;
    return { stage, count, fromPrevious, fromTop };
  });
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Every day from `from` to `to` (inclusive of from's day, exclusive of to) in a zone. */
export function daysInRange(from: Date, to: Date, timeZone: string): string[] {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const out: string[] = [];
  const seen = new Set<string>();
  for (let t = from.getTime(); t < to.getTime(); t += 3_600_000) {
    const d = fmt.format(new Date(t));
    if (!seen.has(d)) {
      seen.add(d);
      out.push(d);
    }
  }
  return out;
}

type Metric = Exclude<keyof DayPoint, "day">;

/** Zero-filled daily series from sparse grouped rows. */
export function fillSeries(days: string[], rows: { metric: Metric; day: string; n: number }[]): DayPoint[] {
  const map = new Map<string, DayPoint>(days.map((d) => [d, { day: d, found: 0, emailed: 0, replied: 0, meetings: 0 }]));
  for (const r of rows) {
    const p = map.get(r.day);
    if (p) p[r.metric] += Number(r.n);
  }
  return days.map((d) => map.get(d)!);
}

export function validTimeZone(tz: string | null | undefined): string {
  const z = tz || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return z;
  } catch {
    throw new OpError(`Unknown time zone "${z}".`, 400);
  }
}

export function parseNumbersRange(from?: string | null, to?: string | null, now = new Date()) {
  const t = to ? new Date(to) : now;
  const f = from ? new Date(from) : new Date(t.getTime() - 30 * 86_400_000);
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) throw new OpError("from and to must be dates (ISO 8601).", 400);
  if (t <= f) throw new OpError("to must be after from.", 400);
  if (t.getTime() - f.getTime() > MAX_RANGE_DAYS * 86_400_000) throw new OpError(`A range can be at most ${MAX_RANGE_DAYS} days.`, 400);
  return { from: f, to: t };
}

/* -------------------------------- Queries -------------------------------- */

export interface NumbersFilter {
  from: Date;
  to: Date;
  campaignId?: string | null;
  mailboxId?: string | null;
  timeZone?: string;
}

const n = (v: unknown) => Number(v ?? 0);

export async function getNumbers(userId: string, f: NumbersFilter) {
  const tz = validTimeZone(f.timeZone);
  const { from, to } = f;
  const campaignId = f.campaignId || null;
  const mailboxId = f.mailboxId || null;
  if (campaignId) {
    const c = await prisma.campaign.findFirst({ where: { id: campaignId, userId }, select: { id: true } });
    if (!c) throw new OpError("Campaign not found", 404);
  }
  if (mailboxId) {
    const m = await prisma.mailbox.findFirst({ where: { id: mailboxId, userId }, select: { id: true } });
    if (!m) throw new OpError("Inbox not found", 404);
  }

  const day = (col: Prisma.Sql) => Prisma.sql`to_char(date_trunc('day', (${col} AT TIME ZONE 'UTC') AT TIME ZONE ${tz}), 'YYYY-MM-DD')`;
  // People in the campaign, when one is chosen.
  const inCampaign = (col: Prisma.Sql) =>
    campaignId
      ? Prisma.sql`AND ${col} IN (SELECT "contactId" FROM campaign_enrollments WHERE "userId" = ${userId} AND "campaignId" = ${campaignId})`
      : Prisma.empty;
  const outboundFilter = Prisma.sql`${campaignId ? Prisma.sql`AND o."campaignId" = ${campaignId}` : Prisma.empty} ${mailboxId ? Prisma.sql`AND o."mailboxId" = ${mailboxId}` : Prisma.empty}`;
  const replyFilter = Prisma.sql`m."userId" = ${userId} AND m.direction = 'INBOUND' AND m."contactId" IS NOT NULL
    AND COALESCE(m.intent, '') NOT IN (${Prisma.join(NON_REPLY_INTENTS)})
    AND m."receivedAt" >= ${from} AND m."receivedAt" < ${to}
    ${mailboxId ? Prisma.sql`AND m."mailboxId" = ${mailboxId}` : Prisma.empty} ${inCampaign(Prisma.sql`m."contactId"`)}`;

  // "Found" with a campaign chosen means people enrolled in it; with an inbox
  // chosen it is not attributable, so it stays the workspace total.
  const foundSeries = campaignId
    ? Prisma.sql`SELECT 'found' AS metric, ${day(Prisma.sql`e."createdAt"`)} AS day, count(*)::int AS n FROM campaign_enrollments e
        WHERE e."userId" = ${userId} AND e."campaignId" = ${campaignId} AND e."createdAt" >= ${from} AND e."createdAt" < ${to} GROUP BY 2`
    : Prisma.sql`SELECT 'found' AS metric, d AS day, count(*)::int AS n FROM (
          SELECT ${day(Prisma.sql`"createdAt"`)} AS d FROM entities WHERE "userId" = ${userId} AND "createdAt" >= ${from} AND "createdAt" < ${to}
          UNION ALL
          SELECT ${day(Prisma.sql`"createdAt"`)} AS d FROM contacts WHERE "userId" = ${userId} AND "createdAt" >= ${from} AND "createdAt" < ${to}
        ) x GROUP BY d`;

  const seriesQuery = Prisma.sql`
    ${foundSeries}
    UNION ALL
    SELECT 'emailed', ${day(Prisma.sql`o."sentAt"`)}, count(*)::int FROM outbound_emails o
      WHERE o."userId" = ${userId} AND o.status = 'SENT' AND o."sentAt" >= ${from} AND o."sentAt" < ${to} ${outboundFilter} GROUP BY 2
    UNION ALL
    SELECT 'replied', ${day(Prisma.sql`m."receivedAt"`)}, count(*)::int FROM scalar_outreach_messages m WHERE ${replyFilter} GROUP BY 2
    UNION ALL
    SELECT 'meetings', ${day(Prisma.sql`mt."createdAt"`)}, count(*)::int FROM meetings mt
      WHERE mt."userId" = ${userId} AND mt."createdAt" >= ${from} AND mt."createdAt" < ${to} ${inCampaign(Prisma.sql`mt."contactId"`)} GROUP BY 2`;

  const foundPeople = campaignId
    ? Prisma.sql`SELECT c.id, c."emailStatus" FROM contacts c JOIN campaign_enrollments e ON e."contactId" = c.id
        WHERE e."userId" = ${userId} AND e."campaignId" = ${campaignId} AND e."createdAt" >= ${from} AND e."createdAt" < ${to}`
    : Prisma.sql`SELECT c.id, c."emailStatus" FROM contacts c WHERE c."userId" = ${userId} AND c."createdAt" >= ${from} AND c."createdAt" < ${to}`;

  const funnelQuery = Prisma.sql`
    WITH found AS (${foundPeople})
    SELECT
      (SELECT count(*) FROM found)::int AS found,
      (SELECT count(*) FROM found WHERE "emailStatus" = 'verified')::int AS verified_email,
      (SELECT count(DISTINCT o."contactId") FROM outbound_emails o
        WHERE o."userId" = ${userId} AND o.status = 'SENT' AND o."sentAt" >= ${from} AND o."sentAt" < ${to} ${outboundFilter})::int AS emailed,
      (SELECT count(DISTINCT m."contactId") FROM scalar_outreach_messages m WHERE ${replyFilter})::int AS replied,
      (SELECT count(DISTINCT m."contactId") FROM scalar_outreach_messages m WHERE ${replyFilter} AND m.intent IN (${Prisma.join(INTERESTED_INTENTS)}))::int AS interested,
      (SELECT count(DISTINCT mt."contactId") FROM meetings mt
        WHERE mt."userId" = ${userId} AND mt."contactId" IS NOT NULL AND mt."createdAt" >= ${from} AND mt."createdAt" < ${to} ${inCampaign(Prisma.sql`mt."contactId"`)})::int AS meeting,
      (SELECT count(*) FROM (
        SELECT pe."contactId" FROM pipeline_entries pe WHERE pe."userId" = ${userId} AND pe.stage = 'WON' AND pe."updatedAt" >= ${from} AND pe."updatedAt" < ${to} ${inCampaign(Prisma.sql`pe."contactId"`)}
        UNION
        SELECT c.id FROM contacts c WHERE c."userId" = ${userId} AND c.status = 'WON' AND c."updatedAt" >= ${from} AND c."updatedAt" < ${to} ${inCampaign(Prisma.sql`c.id`)}
      ) w)::int AS won`;

  const byCampaignQuery = Prisma.sql`
    SELECT ca.id, ca.name, ca.status::text AS status,
      (SELECT count(*) FROM campaign_enrollments e WHERE e."campaignId" = ca.id AND e."createdAt" >= ${from} AND e."createdAt" < ${to})::int AS enrolled,
      (SELECT count(*) FROM outbound_emails o WHERE o."userId" = ${userId} AND o."campaignId" = ca.id AND o.status = 'SENT'
        AND o."sentAt" >= ${from} AND o."sentAt" < ${to} ${mailboxId ? Prisma.sql`AND o."mailboxId" = ${mailboxId}` : Prisma.empty})::int AS emailed,
      (SELECT count(DISTINCT m."contactId") FROM scalar_outreach_messages m
        WHERE m."userId" = ${userId} AND m.direction = 'INBOUND' AND COALESCE(m.intent, '') NOT IN (${Prisma.join(NON_REPLY_INTENTS)})
        AND m."receivedAt" >= ${from} AND m."receivedAt" < ${to} ${mailboxId ? Prisma.sql`AND m."mailboxId" = ${mailboxId}` : Prisma.empty}
        AND m."contactId" IN (SELECT "contactId" FROM campaign_enrollments WHERE "campaignId" = ca.id))::int AS replied,
      (SELECT count(*) FROM campaign_enrollments e WHERE e."campaignId" = ca.id AND e."stopReason" = 'meeting_booked'
        AND e."updatedAt" >= ${from} AND e."updatedAt" < ${to})::int AS meetings
    FROM campaigns ca WHERE ca."userId" = ${userId} ${campaignId ? Prisma.sql`AND ca.id = ${campaignId}` : Prisma.empty}
    ORDER BY ca."createdAt" DESC LIMIT 100`;

  const byMailboxQuery = Prisma.sql`
    SELECT mb.id, mb.email, mb.status::text AS status,
      (SELECT count(*) FROM outbound_emails o WHERE o."mailboxId" = mb.id AND o.status = 'SENT' AND o."sentAt" >= ${from} AND o."sentAt" < ${to}
        ${campaignId ? Prisma.sql`AND o."campaignId" = ${campaignId}` : Prisma.empty})::int AS emailed,
      (SELECT count(*) FROM scalar_outreach_messages m WHERE m."mailboxId" = mb.id AND m.direction = 'INBOUND' AND m."contactId" IS NOT NULL
        AND COALESCE(m.intent, '') NOT IN (${Prisma.join(NON_REPLY_INTENTS)}) AND m."receivedAt" >= ${from} AND m."receivedAt" < ${to}
        ${inCampaign(Prisma.sql`m."contactId"`)})::int AS replied,
      (SELECT count(*) FROM scalar_outreach_messages m WHERE m."mailboxId" = mb.id AND m.intent = 'bounce' AND m."receivedAt" >= ${from} AND m."receivedAt" < ${to})::int AS bounced
    FROM scalar_outreach_mailboxes mb WHERE mb."userId" = ${userId} ${mailboxId ? Prisma.sql`AND mb.id = ${mailboxId}` : Prisma.empty}
    ORDER BY mb."createdAt" ASC LIMIT 100`;

  const usageQuery = Prisma.sql`
    SELECT ${day(Prisma.sql`"createdAt"`)} AS day, action, (-sum(delta))::int AS credits, count(*)::int AS calls
    FROM credit_ledger WHERE "userId" = ${userId} AND delta < 0 AND "createdAt" >= ${from} AND "createdAt" < ${to}
    GROUP BY 1, 2 ORDER BY 1, 2`;

  const [seriesRows, funnelRows, byCampaign, byMailbox, usageRows] = await Promise.all([
    prisma.$queryRaw<{ metric: Metric; day: string; n: number }[]>(seriesQuery),
    prisma.$queryRaw<Record<FunnelStage, number>[]>(funnelQuery),
    prisma.$queryRaw<{ id: string; name: string; status: string; enrolled: number; emailed: number; replied: number; meetings: number }[]>(byCampaignQuery),
    prisma.$queryRaw<{ id: string; email: string; status: string; emailed: number; replied: number; bounced: number }[]>(byMailboxQuery),
    prisma.$queryRaw<{ day: string; action: string; credits: number; calls: number }[]>(usageQuery),
  ]);

  const series = fillSeries(daysInRange(from, to, tz), seriesRows);
  const totals = series.reduce((a, p) => ({ found: a.found + p.found, emailed: a.emailed + p.emailed, replied: a.replied + p.replied, meetings: a.meetings + p.meetings }), {
    found: 0,
    emailed: 0,
    replied: 0,
    meetings: 0,
  });
  const usageByDay = new Map<string, { day: string; credits: number; byAction: Record<string, number> }>();
  for (const r of usageRows) {
    const u = usageByDay.get(r.day) ?? { day: r.day, credits: 0, byAction: {} };
    u.credits += n(r.credits);
    u.byAction[r.action] = (u.byAction[r.action] ?? 0) + n(r.credits);
    usageByDay.set(r.day, u);
  }

  return {
    range: { from: from.toISOString(), to: to.toISOString(), timeZone: tz, campaignId, mailboxId },
    totals,
    series,
    funnel: computeFunnel(funnelRows[0] ?? {}),
    byCampaign: byCampaign.map((c) => ({ ...c, replyRate: c.emailed > 0 ? round(n(c.replied) / n(c.emailed)) : null })),
    byMailbox: byMailbox.map((m) => ({
      ...m,
      replyRate: m.emailed > 0 ? round(n(m.replied) / n(m.emailed)) : null,
      bounceRate: m.emailed > 0 ? round(n(m.bounced) / n(m.emailed)) : null,
    })),
    usage: {
      totalCredits: usageRows.reduce((a, r) => a + n(r.credits), 0),
      byDay: [...usageByDay.values()],
    },
  };
}
