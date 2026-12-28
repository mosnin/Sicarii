import { inLane, laneNumber, laneName, type DeliveryLane, type DeliveryPlan } from "./partitions";
import { randomUUID } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export type MailQueue = "approval" | "delivery" | "writing" | "inbox" | "reply" | "history" | "claim";
export type Bookmark = { queue: string; after: string; turns: bigint };
type Capture = (position: Bookmark) => void;
type Selection = {
  queue: MailQueue;
  size: number;
  now: Date;
  seen?: ReadonlySet<string>;
  capture?: Capture;
  pass?: string;
  lane?: DeliveryLane;
};

export function pendingPolicy() {
  return Prisma.sql`o.status='PENDING_APPROVAL' AND o.kind IN ('COLD','FOLLOW_UP','BREAKUP')
    AND o."claimedAt" IS NULL AND o."sentAt" IS NULL
    AND (s."autopilotIncludeWaiting" OR o."createdAt">s."autopilotSince")
    AND NOT EXISTS (SELECT 1 FROM scalar_mail_decisions d WHERE d."emailId"=o.id
      AND d.revision=o."reviewRevision" AND d.action='withdraw')`;
}
export function dueDelivery(now: Date) {
  return Prisma.sql`o.status='APPROVED' AND o."claimedAt" IS NULL AND o."sentAt" IS NULL
    AND (o."notBefore" IS NULL OR o."notBefore"<=${now}::timestamp)`;
}
export function deliveryPriority() {
  return Prisma.sql`GREATEST(o."createdAt",o."approvedAt",o."notBefore",o."lastAttemptAt") -
      CASE WHEN o.kind IN ('REPLY','LEAD_ANSWER') AND
        (o."lastAttemptAt" IS NULL OR o."lastAttemptAt"<o."approvedAt")
        THEN interval '10 minutes' ELSE interval '0 minutes' END`;
}
export const claimExpiryMs = 15 * 60_000;
export function dueEnrollment(now: Date) {
  return Prisma.sql`e.status='ACTIVE' AND c.status='ACTIVE' AND c."userId"=e."userId"
    AND (e."nextDueAt"<=${now}::timestamp OR (e."nextStep"=0 AND e."nextDueAt" IS NULL AND
      NOT EXISTS(SELECT 1 FROM outbound_emails o WHERE o."enrollmentId"=e.id)))`;
}
export function unread(now: Date) {
  return Prisma.sql`m.direction='INBOUND' AND m.intent IS NULL AND (m."handledAt" IS NULL OR
    m."handledAt"<${new Date(+now - 15 * 60_000)}::timestamp)`;
}

function hasWork(queue: MailQueue, now: Date) {
  switch (queue) {
    case "approval":
      return Prisma.sql`EXISTS(
      SELECT 1 FROM outreach_settings s JOIN team_members a
        ON a."workspaceId"=s."userId" AND a."userId"=s."autopilotBy" AND a.role='admin'
        WHERE s."userId"=w."workspaceId" AND s.autopilot AND s."autopilotSince" IS NOT NULL
          AND s."agentAccessEnabled" AND NOT s."sendingPaused" AND
          EXISTS(SELECT 1 FROM outbound_emails o WHERE o."userId"=s."userId" AND ${pendingPolicy()}))`;
    case "delivery":
      return Prisma.sql`EXISTS(SELECT 1 FROM outreach_settings s
        WHERE s."userId"=w."workspaceId" AND NOT s."sendingPaused")
        AND EXISTS(SELECT 1 FROM outbound_emails o WHERE o."userId"=w."workspaceId" AND ${dueDelivery(now)})`;
    case "history":
      return Prisma.sql`EXISTS(SELECT 1 FROM outbound_emails o WHERE o."userId"=w."workspaceId"
      AND o.status='SENT' AND o."mirrorPending" AND o."mirroredAt" IS NULL)`;
    case "claim":
      return Prisma.sql`EXISTS(SELECT 1 FROM outbound_emails o WHERE o."userId"=w."workspaceId"
      AND o.status='SENDING' AND coalesce(o."claimedAt",o."updatedAt")<${new Date(+now - claimExpiryMs)}::timestamp)`;
    case "writing":
      return Prisma.sql`EXISTS(SELECT 1 FROM campaign_enrollments e
      JOIN campaigns c ON c.id=e."campaignId" WHERE e."userId"=w."workspaceId" AND ${dueEnrollment(now)})`;
    case "inbox":
      return Prisma.sql`EXISTS(SELECT 1 FROM scalar_outreach_mailboxes b
       WHERE b."userId"=w."workspaceId" AND b.status='ACTIVE')`;
    case "reply":
      return Prisma.sql`EXISTS(SELECT 1 FROM scalar_outreach_messages m
       WHERE m."userId"=w."workspaceId" AND ${unread(now)})`;
  }
}

// Drop abandoned scheduling hints, including any left behind by a
// configuration change. Never touch delivery states or business receipts.
export async function pruneMailWaves() {
  return prisma.$executeRaw`
    WITH expired AS (
      SELECT id FROM scalar_sales_mail_waves
      WHERE "retryAt" < (statement_timestamp() AT TIME ZONE 'UTC')-interval '1 day'
      ORDER BY "retryAt",id LIMIT 500 FOR UPDATE SKIP LOCKED
    )
    DELETE FROM scalar_sales_mail_waves w USING expired WHERE w.id=expired.id`;
}

// Only counts and lane numbers enter the durable plan. Never place a
// recipient, workspace identifier or mailbox credential into step data.
export async function planDelivery(count: number, now = new Date()): Promise<DeliveryPlan> {
  const bucket = laneNumber(count);
  const issuer = process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "");
  if (!issuer) return { count, active: [] };
  if (count === 1) return { count, active: [0] };
  const rows = await prisma.$queryRaw<{ slot: number }[]>`
    SELECT DISTINCT ${bucket} AS slot FROM admetos_workspaces w
    WHERE w.issuer=${issuer} AND w."endedAt" IS NULL AND ${hasWork("delivery", now)}
    ORDER BY slot`;
  return { count, active: rows.map((r) => r.slot) };
}

// Walk the workspace index from a durable bookmark, then wrap once. A
// deleted workspace still has a valid position in the ordering. The lock
// lasts only for selection. Every consumer must still claim its own work.
export async function rotate({ queue, size, now, seen, capture, pass, lane }: Selection): Promise<string[]> {
  const issuer = process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "");
  if (!issuer || !Number.isSafeInteger(size) || size <= 0) return [];
  const name = laneName(queue, lane);
  const limit = Math.min(size, 500);
  const skip = seen?.size ? Prisma.sql`AND w."workspaceId"<>ALL(${[...seen]}::text[])` : Prisma.empty;
  const active = Prisma.sql`w.issuer=${issuer} AND w."endedAt" IS NULL ${inLane(lane)} ${skip} AND ${hasWork(queue, now)}`;
  // Store the unfinished primary wave with the new position. On the
  // next successful selection, the same pass replaces its prior wave.
  // Tracked passes only ever request one small wave.
  if (pass && size > 8) throw Error("The pending wave is too large.");
  const pending = pass
    ? Prisma.sql`, saved AS (
    INSERT INTO scalar_sales_mail_waves(id,queue,issuer,"workspaceIds","retryAt")
      SELECT ${pass},m.queue,${issuer},p.ids,(clock_timestamp() AT TIME ZONE 'UTC')+interval '4 minutes'
      FROM picked p JOIN moved m ON m.queue=p.queue
      ON CONFLICT (id) DO UPDATE SET "workspaceIds"=excluded."workspaceIds","retryAt"=excluded."retryAt"
      WHERE scalar_sales_mail_waves.queue=excluded.queue AND scalar_sales_mail_waves.issuer=excluded.issuer
      RETURNING queue
    )`
    : Prisma.empty;
  const cursor = pass ? Prisma.sql`(SELECT m.turns FROM saved s WHERE s.queue=m.queue)` : Prisma.sql`m.turns`;
  // Read, lock, choose and advance in one database statement. The second
  // seek has a zero limit when the first fills the wave. Concurrent callers
  // cannot return an assignment before the cursor update commits.
  const choose = async () => prisma.$queryRaw<{ ids: string[]; turns: bigint }[]>`
    WITH bookmark AS MATERIALIZED (
      SELECT queue,"afterWorkspaceId",turns FROM scalar_sales_rotations WHERE queue=${name} FOR UPDATE
    ), ahead AS MATERIALIZED (
      SELECT w."workspaceId" AS id FROM admetos_workspaces w
      WHERE w."workspaceId">coalesce((SELECT "afterWorkspaceId" FROM bookmark),'') AND ${active}
      ORDER BY w."workspaceId" LIMIT ${limit}::int
    ), picked AS MATERIALIZED (
      SELECT b.queue,ARRAY(
        SELECT p.id FROM (
          SELECT id,0 AS part FROM ahead
          UNION ALL
          (SELECT w."workspaceId" AS id,1 AS part FROM admetos_workspaces w
           WHERE w."workspaceId"<=b."afterWorkspaceId" AND ${active}
           ORDER BY w."workspaceId" LIMIT ${limit}::int-(SELECT count(*) FROM ahead))
        ) p ORDER BY p.part,p.id
      ) AS ids FROM bookmark b
    ), moved AS (
      UPDATE scalar_sales_rotations r SET "afterWorkspaceId"=p.ids[cardinality(p.ids)],
        turns=r.turns+cardinality(p.ids),"advancedAt"=clock_timestamp()
      FROM picked p WHERE r.queue=p.queue AND cardinality(p.ids)>0
      RETURNING r.queue,r.turns
    )
    ${pending}
    SELECT p.ids,${cursor} AS turns FROM picked p LEFT JOIN moved m ON m.queue=p.queue`;
  let [row] = await choose();
  if (!row) {
    await prisma.$executeRaw`INSERT INTO scalar_sales_rotations(queue) VALUES(${name}) ON CONFLICT DO NOTHING`;
    [row] = await choose();
  }
  if (!row || !row.ids.length) return [];
  if (typeof row.turns !== "bigint") throw new Error("The queue bookmark was not recorded.");
  capture?.({ queue: name, after: row.ids.at(-1)!, turns: row.turns });
  return row.ids;
}

// Unused slots sometimes pay for a partial second round. Preserve that
// position too, so on three busy workspaces with five slots, the missing
// second slot rotates. Never rewind a later worker's cursor.
export async function advance(position: Bookmark | undefined, ids: string[]) {
  if (!position || !ids.length) return position;
  const after = ids.at(-1)!;
  if (after === position.after) return position;
  const changed = await prisma.$executeRaw`
    UPDATE scalar_sales_rotations SET "afterWorkspaceId"=${after},
      turns=turns+${ids.length}::bigint,"advancedAt"=clock_timestamp()
    WHERE queue=${position.queue} AND turns=${position.turns} AND "afterWorkspaceId"=${position.after}`;
  if (!changed) return undefined;
  return { ...position, after, turns: position.turns + BigInt(ids.length) };
}

export function bounded(n: number | undefined, fallback: number, maximum: number) {
  if (n === undefined) return fallback;
  return Number.isSafeInteger(n) && n > 0 ? Math.min(maximum, n) : 0;
}

// Spend at most one wave on recovery per pass. The oldest expired wave
// is divided if the caller has fewer slots. Returning its IDs consumes
// this one extra opportunity even if another interruption follows.
// Ordinary rotation continues after the last durable bookmark.
async function recoverWave(queue: MailQueue, now: Date, size: number, lane?: DeliveryLane) {
  const name = laneName(queue, lane);
  const issuer = process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "");
  if (!issuer || !size) return [];
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    WITH lost AS MATERIALIZED (
      SELECT id,"workspaceIds" AS ids FROM scalar_sales_mail_waves
      WHERE queue=${name} AND issuer=${issuer} AND "retryAt" <= (statement_timestamp() AT TIME ZONE 'UTC')
      ORDER BY "retryAt",id LIMIT 1 FOR UPDATE SKIP LOCKED
    ), finished AS (
      DELETE FROM scalar_sales_mail_waves s USING lost
      WHERE s.id=lost.id AND cardinality(lost.ids)<=${size}::int
    ), remaining AS (
      UPDATE scalar_sales_mail_waves s SET "workspaceIds"=lost.ids[(${size}::int+1):]
      FROM lost WHERE s.id=lost.id AND cardinality(lost.ids)>${size}::int
    )
    SELECT w."workspaceId" AS id FROM lost,
      LATERAL unnest(lost.ids[1:${size}::int]) WITH ORDINALITY AS retry(owner,ord)
      JOIN admetos_workspaces w ON retry.owner=w."workspaceId"
      WHERE w.issuer=${issuer} AND w."endedAt" IS NULL ${inLane(lane)} AND ${hasWork(queue, now)}
      ORDER BY retry.ord`;
  return rows.map((row) => row.id);
}

type Pass = {
  queue: MailQueue;
  lane?: DeliveryLane;
  limit: number;
  now: Date;
  end: number;
  concurrency: number;
  capture?: Capture;
  // Return false only if the wave never reached its work.
  service: (ids: string[]) => Promise<boolean>;
};

export async function primaryTurns({ queue, limit, now, end, concurrency, capture, service, lane }: Pass) {
  const seen = new Set<string>();
  const slots = bounded(concurrency, 4, 8);
  if (!slots || !limit || performance.now() >= end) return { tenants: 0, resumed: 0 };
  const pass = randomUUID();
  let pending = false;
  const retry = await recoverWave(queue, now, Math.min(limit, slots), lane);
  if (retry.length) {
    for (const id of retry) seen.add(id);
    if (performance.now() >= end || !(await service(retry)))
      return { tenants: seen.size, resumed: retry.length };
  }
  while (seen.size < limit && performance.now() < end) {
    const size = Math.min(slots, limit - seen.size);
    const ids = await rotate({ queue, size, now, seen, capture, pass, lane });
    if (!ids.length) break;
    pending = true;
    for (const id of ids) seen.add(id);
    if (performance.now() >= end || !(await service(ids)))
      return { tenants: seen.size, resumed: retry.length };
    if (ids.length < size) break;
  }
  // On a process exit the final wave is still durable. Even a late
  // acknowledgement can only retire this pass's own pending row.
  if (pending) await prisma.salesMailWave.deleteMany({ where: { id: pass, queue: laneName(queue, lane) } });
  return { tenants: seen.size, resumed: retry.length };
}

// Advance only one bounded wave at a time.
export async function waves(
  queue: MailQueue,
  limit: number,
  now: Date,
  work: (userId: string) => Promise<void>,
  end: number,
  concurrency = 4,
  capture?: Capture,
) {
  let errors = 0;
  const result = await primaryTurns({
    queue,
    limit,
    now,
    end,
    concurrency,
    capture,
    service: async (ids) => {
      await Promise.all(
        ids.map(async (id) => {
          try {
            await work(id);
          } catch {
            errors++;
          }
        }),
      );
      return true;
    },
  });
  return { ...result, errors, interrupted: performance.now() >= end };
}
