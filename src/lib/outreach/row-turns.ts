import type { DeliveryLane } from "./partitions";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  advance,
  type Bookmark,
  bounded,
  deliveryPriority,
  dueDelivery,
  dueEnrollment,
  unread,
  primaryTurns,
} from "./rotation";

type RowQueue = "inbox" | "reply" | "writing" | "delivery" | "history";
type Slot = { workspace: string; seen: string[]; ready: string[]; more: boolean };
type Options = {
  queue: RowQueue;
  now: Date;
  limit: number;
  perTenant: number;
  tenantLimit?: number;
  lane?: DeliveryLane;
  end: number;
  visit: (userId: string, id: string) => Promise<"stop" | void>;
};
const batchSize = 16;
const lanes = 4;

// Prefetch identifiers only. A slow mailbox cannot occupy a connection
// while its provider works. Never keep credentials in the pending list.
// Sort by time since first eligibility or last attempt, whichever is later.
// Otherwise a steady inflow of new rows can crowd out every retry.
async function pages(queue: RowQueue, slots: Slot[], now: Date, quota: number, prefetch: number) {
  if (!slots.length) return;
  // The selected identifiers are globally unique within each table.
  const seen = slots.flatMap((s) => s.seen);
  const skip = seen.length ? Prisma.sql`AND x.id<>ALL(${seen}::text[])` : Prisma.empty;
  const select =
    queue === "inbox"
      ? Prisma.sql`
    SELECT b.id,GREATEST(b."readAttemptAt",b."createdAt") AS priority
    FROM scalar_outreach_mailboxes b WHERE b."userId"=w.owner AND b.status='ACTIVE'`
      : queue === "history"
        ? Prisma.sql`
    SELECT o.id,o."updatedAt" AS priority FROM outbound_emails o WHERE o."userId"=w.owner AND
      o.status='SENT' AND o."mirrorPending" AND o."mirroredAt" IS NULL`
        : queue === "delivery"
          ? Prisma.sql`
    SELECT o.id,${deliveryPriority()} AS priority,o."lastAttemptAt",o."createdAt"
      FROM outbound_emails o WHERE o."userId"=w.owner AND ${dueDelivery(now)}`
          : queue === "reply"
            ? Prisma.sql`
    SELECT m.id,GREATEST(m."handledAt",m."createdAt") AS priority
    FROM scalar_outreach_messages m WHERE m."userId"=w.owner AND ${unread(now)}`
            : Prisma.sql`
    SELECT e.id,GREATEST(e."lastOfferedAt",e."nextDueAt",e."createdAt") AS priority
    FROM campaign_enrollments e JOIN campaigns c ON c.id=e."campaignId"
    WHERE e."userId"=w.owner AND ${dueEnrollment(now)}`;
  const ties =
    queue === "delivery" ? Prisma.sql`x."lastAttemptAt" NULLS FIRST, x."createdAt",` : Prisma.empty;
  const items = await prisma.$queryRaw<{ owner: string; ids: string[] }[]>`
    SELECT w.owner,ARRAY(
      SELECT x.id FROM (${select}) x WHERE true ${skip}
      ORDER BY x.priority,${ties} x.id LIMIT ${prefetch + 1}::int
    ) AS ids FROM unnest(${slots.map((slot) => slot.workspace)}::text[]) AS w(owner)`;
  const byOwner = new Map(items.map((item) => [item.owner, item.ids]));
  for (const slot of slots) {
    const rows = byOwner.get(slot.workspace) ?? [];
    const n = Math.min(prefetch, quota - slot.seen.length);
    slot.ready = rows.slice(0, n);
    slot.more = rows.length > n;
  }
}

// First issue one turn to each workspace. Unused capacity returns to
// workspaces that have a second row, then a third. Even if every call
// times out, only the selected wave can be stranded by a process exit.
// Business code reloads the row and must claim it before acting on it.
export async function rowTurns({ queue, now, limit, perTenant, tenantLimit, end, visit, lane }: Options) {
  const capacity = bounded(limit, 0, queue === "delivery" ? 50000 : 500);
  const tenants = bounded(tenantLimit, 500, 500);
  const quota = bounded(perTenant, 0, Math.min(capacity, 500));
  let attempts = 0;
  let errors = 0;
  const capped: string[] = [];
  let next: Slot[] = [];
  async function take(slot: Slot) {
    const id = slot.ready.shift();
    if (!id || performance.now() >= end) return false;
    slot.seen.push(id);
    attempts++;
    try {
      if ((await visit(slot.workspace, id)) === "stop") return false;
    } catch {
      errors++;
    }
    if (!slot.ready.length && !slot.more) return false;
    if (slot.seen.length >= quota) {
      capped.push(slot.workspace);
      return false;
    }
    return true;
  }
  // Stable order within a wave, regardless of latency. A fast workspace
  // cannot take another turn before the slow ones have had their turn.
  let position: Bookmark | undefined;
  async function serve(group: Slot[], prefetch = batchSize) {
    try {
      await pages(
        queue,
        group.filter((s) => !s.ready.length),
        now,
        quota,
        prefetch,
      );
    } catch {
      errors += group.length;
      return true;
    }
    if (performance.now() >= end) return false;
    const keep = await Promise.all(group.map(take));
    next.push(...group.filter((_, i) => keep[i]));
    return true;
  }
  const allowance = quota ? Math.min(tenants, capacity) : 0;
  const first = await primaryTurns({
    queue,
    lane,
    limit: allowance,
    concurrency: lanes,
    now,
    end,
    capture: (value) => {
      position = value;
    },
    service: async (ids) => {
      // Refill only for workspaces with a next turn.
      const initially = Math.min(batchSize, quota, Math.ceil(capacity / allowance));
      return serve(
        ids.map((workspace) => ({ workspace, seen: [], ready: [], more: true })),
        initially,
      );
    },
  });
  // If other workspaces might be waiting beyond this page, give them
  // the next primary turn. Extra checks must not rewind the page.
  if (first.resumed || (first.tenants === tenants && capacity > tenants)) position = undefined;
  while (next.length && attempts < capacity && performance.now() < end) {
    const round = next;
    next = [];
    let i = 0;
    while (i < round.length && attempts < capacity && performance.now() < end) {
      const group = round.slice(i, i + Math.min(lanes, capacity - attempts));
      i += group.length;
      position = await advance(
        position,
        group.map((s) => s.workspace),
      );
      await serve(group);
    }
  }
  return { attempts, errors, capped, ...first, interrupted: performance.now() >= end };
}
