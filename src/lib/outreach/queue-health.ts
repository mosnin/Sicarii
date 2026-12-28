import { Prisma } from "@/generated/prisma/client";
import { dueDelivery, dueEnrollment, pendingPolicy, unread } from "./rotation";

// Targets are checks for missed passes. They are not delivery promises.
// Retain the original due time as well as time since last service. A
// sender without a slot can receive checks for hours without delivering.
const targets = { reply: 20, inbox: 10, writing: 30, approval: 10, delivery: 10, claim: 15, history: 15 };
type Key = keyof typeof targets;
type Policy = "paused" | "manual" | "access" | "spend" | "authority";
type Timing = {
  queue: Key;
  due: number;
  oldestSeconds: number | null;
  uncheckedSeconds: number | null;
  late: number;
  targetMinutes: number;
  blocked: Policy | null;
};

export async function queueHealth(tx: Prisma.TransactionClient, userId: string, now: Date) {
  function lane(queue: Key, rows: Prisma.Sql) {
    const minutes = targets[queue];
    const threshold = new Date(+now - minutes * 60000);
    return Prisma.sql`
      SELECT ${queue}::text AS queue,${minutes}::int AS "targetMinutes",count(*)::int AS due,
        floor(extract(epoch FROM (${now}::timestamp-min(due))))::int AS "oldestSeconds",
        floor(extract(epoch FROM (${now}::timestamp-min(GREATEST(due,checked)))))::int AS "uncheckedSeconds",
        count(*) FILTER(WHERE GREATEST(due,checked)<=${threshold}::timestamp)::int AS late
      FROM (${rows}) candidates WHERE due<=${now}::timestamp`;
  }
  const measure = [
    lane(
      "reply",
      Prisma.sql`SELECT GREATEST(m."createdAt",m."handledAt"+interval '15 minutes') AS due,
      m."handledAt" AS checked FROM scalar_outreach_messages m WHERE m."userId"=${userId} AND ${unread(now)}`,
    ),
    lane(
      "inbox",
      Prisma.sql`SELECT GREATEST(b."createdAt",b."readAttemptAt"+interval '10 minutes') AS due,
      b."readAttemptAt" AS checked FROM scalar_outreach_mailboxes b WHERE b."userId"=${userId} AND b.status='ACTIVE'`,
    ),
    lane(
      "writing",
      Prisma.sql`SELECT GREATEST(e."createdAt",e."nextDueAt") AS due,e."lastOfferedAt" AS checked
      FROM campaign_enrollments e JOIN campaigns c ON c.id=e."campaignId"
      WHERE e."userId"=${userId} AND ${dueEnrollment(now)}`,
    ),
    lane(
      "approval",
      Prisma.sql`SELECT GREATEST(o."createdAt",s."autopilotSince") AS due,NULL::timestamp AS checked
      FROM outreach_settings s JOIN outbound_emails o ON o."userId"=s."userId"
      WHERE s."userId"=${userId} AND s.autopilot AND s."autopilotSince" IS NOT NULL AND ${pendingPolicy()}`,
    ),
    lane(
      "delivery",
      Prisma.sql`SELECT GREATEST(o."createdAt",o."approvedAt",o."notBefore") AS due,
      o."lastAttemptAt" AS checked FROM outbound_emails o WHERE o."userId"=${userId} AND ${dueDelivery(now)}`,
    ),
    lane(
      "claim",
      Prisma.sql`SELECT coalesce(o."claimedAt",o."updatedAt") AS due,NULL::timestamp AS checked
      FROM outbound_emails o WHERE o."userId"=${userId} AND o.status='SENDING'`,
    ),
    lane(
      "history",
      Prisma.sql`SELECT coalesce(o."sentAt",o."createdAt") AS due,o."updatedAt" AS checked
      FROM outbound_emails o WHERE o."userId"=${userId} AND o.status='SENT' AND o."mirrorPending"`,
    ),
  ];
  const data = await tx.$queryRaw<Timing[]>`
    WITH queue_windows AS (${Prisma.join(measure, " UNION ALL ")})
    SELECT q.*,CASE
      WHEN q.queue='approval' AND (s.autopilot IS NOT TRUE OR s."autopilotSince" IS NULL) THEN 'manual'
      WHEN q.queue='approval' AND NOT EXISTS(SELECT 1 FROM team_members a WHERE
        a."workspaceId"=s."userId" AND a."userId"=s."autopilotBy" AND a.role='admin') THEN 'authority'
      WHEN q.queue IN ('approval','delivery') AND s."sendingPaused" THEN 'paused'
      WHEN q.queue IN ('approval','writing') AND s."agentAccessEnabled" IS FALSE THEN 'access'
      WHEN q.queue='writing' AND s."agentMayBuy" IS FALSE THEN 'spend'
    END AS blocked
    FROM queue_windows q LEFT JOIN outreach_settings s ON s."userId"=${userId}`;
  const order = Object.keys(targets);
  return data
    .sort((a, b) => order.indexOf(a.queue) - order.indexOf(b.queue))
    .map((q) => ({ ...q, late: q.blocked ? null : q.late }));
}
