import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { queueHealth } from "@/lib/outreach/queue-health";
import { domainQueues } from "./domain-queues";
import { readSnapshot } from "./snapshot";
import { workAccess } from "./authority";
import { databaseNow } from "./work-dispatch";
import type { Caller } from "./work";

type Tx = Prisma.TransactionClient;
export const operatingWindow = z.object({
  hours: z.union([z.literal(1), z.literal(6), z.literal(24)]).default(6),
  detail: z.boolean().default(false),
});
export const operationsDescription =
  "Workspace operations for 1, 6 or 24 hours. Current queues, review needs, agent outcomes and latency. Detail adds top tools and projects. No messages or spending.";
type CallCounts = {
  tool: string | null;
  total: number;
  failed: number;
  denied: number;
  succeeded: number;
  measured: number;
  mcp: number;
  internal: number;
  latency: number[] | null;
};

// Conditional on a recorded, executed call. Unknown history and refusals
// contribute to neither the numerator nor the denominator.
export function successInterval(succeeded: number, failed: number) {
  const n = succeeded + failed;
  if (n === 0) return null;
  const p = succeeded / n;
  const z = 1.959963984540054;
  const den = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / den;
  const width = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / den;
  return {
    rate: p,
    lower: succeeded === 0 ? 0 : Math.max(0, center - width),
    upper: failed === 0 ? 1 : Math.min(1, center + width),
  };
}

async function calls(tx: Tx, userId: string, from: Date, until: Date, detail: boolean) {
  // Percentiles are exact nearest-rank observations, in milliseconds. Exclude
  // report reads and the assistant's admission record to avoid counting a
  // refresh loop or a turn as completed work. Names are server registrations.
  // The compact call needs one rank calculation. Do not sort every row
  // again by a constant tool name when the caller did not request details.
  const group = detail
    ? Prisma.sql`
    GROUP BY GROUPING SETS ((), (tool))
    ORDER BY GROUPING(tool) DESC, failed DESC, denied DESC, total DESC, tool ASC
    LIMIT 9`
    : Prisma.empty;
  const [summary, ...tools] = await tx.$queryRaw<CallCounts[]>`
    WITH rows AS (
      SELECT tool,
        allowed, outcome, surface,
        CASE WHEN outcome IN ('succeeded','failed') AND "durationMs" >= 0 THEN "durationMs" END AS ms
      FROM agent_call_logs
      WHERE "userId" = ${userId} AND "createdAt" >= ${from} AND "createdAt" < ${until}
        AND tool NOT IN ('sales_operations','internal_agent')
    )
    SELECT ${detail ? Prisma.sql`tool` : Prisma.sql`NULL::text AS tool`}, count(*)::int AS total,
      count(*) FILTER (WHERE outcome = 'succeeded')::int AS succeeded,
      count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
      count(*) FILTER (WHERE NOT allowed)::int AS denied,
      count(ms)::int AS measured,
      count(*) FILTER (WHERE surface = 'mcp')::int AS mcp,
      count(*) FILTER (WHERE surface = 'internal')::int AS internal,
      percentile_disc(ARRAY[0.50,0.95,0.99]) WITHIN GROUP (ORDER BY ms) AS latency
    FROM rows ${group}`;
  const { total, failed, succeeded, denied, measured, mcp, internal, latency } = summary;
  return {
    total,
    failed,
    succeeded,
    denied,
    unknown: total - failed - succeeded - denied,
    mcp,
    internal,
    measured,
    latencyMs: measured ? { p50: latency![0], p95: latency![1], p99: latency![2] } : null,
    success: successInterval(succeeded, failed),
    ...(detail
      ? {
          tools: tools.map(({ tool, total, failed, denied, succeeded, latency }) => ({
            tool: tool!,
            total,
            failed,
            denied,
            succeeded,
            p95: latency?.[1] ?? null,
          })),
        }
      : {}),
  };
}

type WorkCounts = {
  id: string | null;
  projects: number;
  paused: number;
  slots: number;
  active: number;
  held: number;
  expired: number;
  waiting: number;
  ready: number;
  overdue: number;
  done: number;
};

async function fleet(tx: Tx, userId: string, from: Date, until: Date, detail: boolean, human: boolean) {
  // Aggregate projects first so that slots and paused counts are not
  // multiplied by the number of tasks. Expiry is visible before the sweep.
  const group = detail
    ? Prisma.sql`
    GROUP BY GROUPING SETS ((),(id))
    HAVING GROUPING(id)=1 OR sum(held+expired+overdue+active+waiting+ready)>0
    ORDER BY GROUPING(id) DESC, held DESC, overdue DESC, active DESC, ready DESC, id
    LIMIT 7`
    : Prisma.empty;
  const [totals, ...items] = await tx.$queryRaw<WorkCounts[]>`
    WITH projects AS (
      SELECT p.id,p.paused,p.slots,
        count(*) FILTER (WHERE state = 'leased' AND "leaseUntil" > ${until}) AS active,
        count(*) FILTER (WHERE state = 'held') AS held,
        count(*) FILTER (WHERE state = 'leased' AND ("leaseUntil" <= ${until} OR "leaseUntil" IS NULL)) AS expired,
        count(*) FILTER (WHERE state = 'waiting') AS waiting,
        count(*) FILTER (WHERE state = 'ready') AS ready,
        count(*) FILTER (WHERE state <> 'done' AND "dueAt" < ${until}) AS overdue,
        count(*) FILTER (WHERE state = 'done' AND t."updatedAt" >= ${from} AND t."updatedAt" < ${until}) AS done
      FROM scalar_sales_projects p LEFT JOIN scalar_sales_tasks t ON p.id = t."projectId"
        AND (state <> 'done' OR t."updatedAt" >= ${from})
      WHERE p."userId" = ${userId}
      GROUP BY p.id
    )
    SELECT ${detail ? Prisma.sql`id` : Prisma.sql`NULL::text AS id`}, count(*)::int AS projects, count(*) FILTER (WHERE paused)::int AS paused,
      coalesce(sum(slots) FILTER (WHERE NOT paused),0)::int AS slots,
      coalesce(sum(active),0)::int AS active, coalesce(sum(held+expired),0)::int AS held,
      coalesce(sum(expired),0)::int AS expired, coalesce(sum(waiting),0)::int AS waiting,
      coalesce(sum(ready),0)::int AS ready, coalesce(sum(overdue),0)::int AS overdue,
      coalesce(sum(done),0)::int AS done
    FROM projects ${group}`;
  const labels =
    human && items.length
      ? await tx.salesProject.findMany({
          where: { userId, id: { in: items.map((p) => p.id!) } },
          select: { id: true, name: true },
        })
      : [];
  const { projects, paused, slots, active, held, expired, waiting, ready, overdue, done } = totals;
  return {
    projects,
    paused,
    slots,
    active,
    held,
    expired,
    waiting,
    ready,
    overdue,
    done,
    ...(detail
      ? {
          items: items.map((p) => ({
            id: p.id!,
            name: labels.find((l) => l.id === p.id)?.name,
            paused: !!p.paused,
            active: p.active,
            held: p.held,
            ready: p.ready,
            waiting: p.waiting,
            overdue: p.overdue,
          })),
        }
      : {}),
  };
}

type Review = {
  research: number;
  scheduled: number;
  proposed: number;
  stopped: number;
  delayed: number;
  unresolved: number;
  approvals: number;
  maybeSent: number;
  historyPending:number;
  failedMail:number;
  historyOverdue:number;
  heldMail: number;
  mailErrors: number;
  readingFailed: number;
  catchingUp:number;
  staleInboxes:number;
  checkingReplies:number;
  pausedInboxes: number;
  activeInboxes: number;
  domains: number;
  dns: number;
  registrationReview: number;
  inboxRecovery: number;
  renewals: number;
  agentAccess: boolean;
  sendingPaused: boolean;
};
async function review(tx: Tx, userId: string, until: Date) {
  const reserve = new Date(+until - 120_000);
  const remote = new Date(+until - 86400_000);
  const [queues] = await tx.$queryRaw<Review[]>`
    SELECT r.*,p.*,e.*,m.*,d.*,
      (SELECT count(*)::int FROM outbound_emails WHERE "userId"=${userId} AND "mirrorPending" AND status='SENT') AS "historyPending",
      (SELECT count(*)::int FROM outbound_emails WHERE "userId"=${userId} AND "mirrorPending" AND status='SENT' AND "sentAt"<${new Date(+until-15*60000)}) AS "historyOverdue",
      (SELECT count(*)::int FROM scalar_outreach_messages WHERE "userId"=${userId} AND direction='INBOUND' AND intent IS NULL) AS "checkingReplies",
      coalesce(s."agentAccessEnabled",true) AS "agentAccess",
      coalesce(s."sendingPaused",false) AS "sendingPaused"
    FROM (
      SELECT count(*)::int AS research,
        count(*) FILTER (WHERE state='uncertain' OR (state='reserved' AND "createdAt"<=${reserve})
          OR (state='running' AND "createdAt"<=${remote}))::int AS unresolved
      FROM scalar_research_requests WHERE "userId"=${userId} AND state IN ('uncertain','reserved','running')
    ) r CROSS JOIN (
      SELECT count(*) FILTER (WHERE status='active')::int AS scheduled,
        count(*) FILTER (WHERE status='draft')::int AS proposed,
        count(*) FILTER (WHERE status='paused' AND reason IS DISTINCT FROM 'requested')::int AS stopped,
        count(*) FILTER (WHERE status='active' AND "nextRunAt" < ${new Date(+until - 15 * 60000)})::int AS delayed
      FROM scalar_research_plans WHERE "userId"=${userId} AND status IN ('draft','active','paused')
    ) p CROSS JOIN (
      SELECT count(*) FILTER (WHERE status='PENDING_APPROVAL')::int AS approvals,
        count(*) FILTER (WHERE status='MAYBE_SENT')::int AS "maybeSent",
        count(*) FILTER (WHERE status='FAILED')::int AS "failedMail",
        count(*) FILTER (WHERE status='HELD')::int AS "heldMail"
      FROM outbound_emails WHERE "userId"=${userId} AND status IN ('PENDING_APPROVAL','MAYBE_SENT','HELD','FAILED')
    ) e CROSS JOIN (
      SELECT count(*) FILTER (WHERE status='ERROR')::int AS "mailErrors",
        count(*) FILTER (WHERE status='ACTIVE' AND "readFailures">0)::int AS "readingFailed",
        count(*) FILTER (WHERE status='ACTIVE' AND "readFailures"=0 AND "syncPendingSince" IS NOT NULL)::int AS "catchingUp",
        count(*) FILTER (WHERE status='ACTIVE' AND "readFailures"=0 AND "syncPendingSince" IS NULL
          AND ("lastSyncedAt" IS NULL OR "lastSyncedAt"<${new Date(+until-30*60000)} OR "lastSyncedAt">${until}))::int AS "staleInboxes",
        count(*) FILTER (WHERE status='PAUSED')::int AS "pausedInboxes",
        count(*) FILTER (WHERE status='ACTIVE')::int AS "activeInboxes"
      FROM scalar_outreach_mailboxes WHERE "userId"=${userId}
    ) m CROSS JOIN (
      SELECT count(*) FILTER (WHERE review='setup')::int AS domains,
        count(*) FILTER (WHERE review='dns')::int AS dns,
        count(*) FILTER (WHERE review='registration')::int AS "registrationReview",
        count(*) FILTER (WHERE review='recovery')::int AS "inboxRecovery",
        count(DISTINCT domain) FILTER (WHERE renewal)::int AS renewals
      FROM (${domainQueues(userId, until)}) requests
    ) d LEFT JOIN outreach_settings s ON s."userId"=${userId}`;
  return queues;
}

async function delivery(tx: Tx, orgId: string, until: Date) {
  const [result] = await tx.$queryRaw<{ pending: number; dropped: number; overdue: number }[]>`
    SELECT count(*) FILTER (WHERE "droppedAt" IS NULL)::int AS pending,
      count(*) FILTER (WHERE "droppedAt" IS NOT NULL)::int AS dropped,
      count(*) FILTER (WHERE "droppedAt" IS NULL AND "createdAt"<${new Date(+until - 300_000)})::int AS overdue
    FROM admetos_outbox WHERE "orgId"=${orgId} AND "publishedAt" IS NULL`;
  return result;
}

export function operations(c: Caller, input: z.input<typeof operatingWindow>) {
  const { hours, detail } = operatingWindow.parse(input);
  return readSnapshot(async (tx) => {
    const { binding } = await workAccess(tx, c, { tool: "sales_operations" });
    const until = await databaseNow(tx);
    const from = new Date(+until - hours * 3600_000);
    const graph = await tx.salesGraphSpace.findUnique({
      where: { userId: c.userId },
      select: { enabled: true, lastSyncAt: true },
    });
    const data = {
      hours,
      asOf: until.toISOString(),
      calls: await calls(tx, c.userId, from, until, detail),
      fleet: await fleet(tx, c.userId, from, until, detail, c.actor.startsWith("human:")),
      review: await review(tx, c.userId, until),
      ...(detail?{dispatch:await queueHealth(tx,c.userId,until)}:{}),
      events: binding ? await delivery(tx, binding.orgId, until) : null,
      graph: graph?.enabled ? { lastSync: graph.lastSyncAt?.toISOString() ?? null } : null,
    };
    return data;
  });
}
export type OperatingReport = Awaited<ReturnType<typeof operations>>;
