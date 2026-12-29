import { Prisma } from "@/generated/prisma/client";
import type { AnalyticsRange } from "../analytics-range";
import { paidActions, type PaidUsage } from "../channels/usage";
import { humanIntents } from "../sales/outcomes/evidence";

type Scope = { userId: string; orgId: string };
export type ActivityKey =
  | "people"
  | "companies"
  | "opportunities"
  | "sent"
  | "initial"
  | "booked"
  | "replies"
  | "positive"
  | "optOut";
export type DailyCount = { current: boolean; day: string; kind: ActivityKey; n: number };
export type CreditRow = PaidUsage & { current: boolean };
export type TaskRow = {
  current: boolean;
  kind: "member" | "mcp" | "internal" | "other";
  n: number;
  seconds: number | null;
};
export type ResearchRow = {
  current: boolean;
  delegated: boolean;
  requests: number;
  micros: bigint;
  invalid: number;
};

// All timestamps are persisted as UTC. The prior interval stops at the
// same time of day as today's data. Half-open intervals cannot overlap.
function within(col: Prisma.Sql, r: AnalyticsRange) {
  return Prisma.sql`${col}>=${r.previousStart} AND ${col}<${r.stop}
    AND (${col}<${r.previousStop} OR ${col}>=${r.start})`;
}

export function activityQuery({ userId }: Scope, r: AnalyticsRange) {
  // Reply volume is message activity, independent of any send date.
  // Exclude unclassified, automatic and known unverified senders.
  return Prisma.sql`
  WITH daily AS (
    SELECT 'people' AS kind, "createdAt" AS at
      FROM contacts WHERE "userId"=${userId} AND ${within(Prisma.sql`"createdAt"`, r)}
    UNION ALL
    SELECT 'companies', "createdAt"
      FROM entities WHERE "userId"=${userId} AND ${within(Prisma.sql`"createdAt"`, r)}
    UNION ALL
    SELECT 'opportunities', p."createdAt"
      FROM pipeline_entries p
      JOIN contacts c ON c.id=p."contactId" AND c."userId"=${userId}
      JOIN pipelines b ON b.id=p."pipelineId" AND b."userId"=${userId}
      WHERE p."userId"=${userId} AND ${within(Prisma.sql`p."createdAt"`, r)}
    UNION ALL
    SELECT 'booked', m."createdAt"
      FROM meetings m LEFT JOIN contacts c ON c.id=m."contactId" AND c."userId"=${userId}
      WHERE m."userId"=${userId} AND (m."contactId" IS NULL OR c.id IS NOT NULL)
      AND ${within(Prisma.sql`m."createdAt"`, r)}
    UNION ALL
    SELECT metric.kind,o."sentAt"
      FROM outbound_emails o CROSS JOIN LATERAL (VALUES ('sent',true),('initial',o.kind='COLD' AND o.step=0)) AS metric(kind,include)
      WHERE o."userId"=${userId} AND o.status='SENT' AND metric.include AND ${within(Prisma.sql`o."sentAt"`, r)}
    UNION ALL
    SELECT metric.kind,m."receivedAt"
      FROM scalar_outreach_messages m
      JOIN scalar_outreach_mailboxes b ON b.id=m."mailboxId" AND b."userId"=${userId}
      LEFT JOIN contacts c ON c.id=m."contactId" AND c."userId"=${userId}
      CROSS JOIN LATERAL (VALUES ('replies',true),
         ('positive',m.intent IN ('interested','accepted_offer') AND m."optOutRule" IS NULL),
         ('optOut',m.intent='unsubscribe' OR m."optOutRule" IS NOT NULL)
       ) AS metric(kind,include)
      WHERE m."userId"=${userId} AND m.direction='INBOUND' AND m.intent IN (${Prisma.join(humanIntents)})
        AND (m."contactId" IS NULL OR c.id IS NOT NULL)
        AND m."senderDomainVerified" IS NOT FALSE AND (b.provider<>'AGENTMAIL' OR m."senderDomainVerified" IS TRUE)
        AND m."handledAt"<=${r.now} AND m."createdAt"<=${r.now}
        AND metric.include AND ${within(Prisma.sql`m."receivedAt"`, r)}
  )
  SELECT at>=${r.start} AS current,to_char(at::date,'YYYY-MM-DD') AS day,kind,count(*)::int AS n
  FROM daily GROUP BY 1,2,3`;
}

export function usageQuery({ userId }: Scope, r: AnalyticsRange) {
  return Prisma.sql`WITH charged AS (${paidActions(userId, r.previousStart, r.stop)})
    SELECT at>=${r.start} AS current,to_char(at::date,'YYYY-MM-DD') AS day,action,wallet,sum(credits)::bigint AS credits
    FROM charged WHERE at<${r.previousStop} OR at>=${r.start} GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`;
}

// Research is billed in micro-USD and answers a different question
// from Scalar credit usage. Use the same request date as budget policy.
export function researchQuery({ userId, orgId }: Scope, r: AnalyticsRange) {
  return Prisma.sql`SELECT "createdAt">=${r.start} AS current,delegated,count(*)::int AS requests,
    coalesce(sum("costMicros"),0)::bigint AS micros,
    count(*) FILTER(WHERE "costMicros" IS NULL OR "costMicros"<0 OR "costMicros">"ceilingMicros")::int AS invalid
    FROM scalar_research_requests WHERE "userId"=${userId} AND "orgId"=${orgId} AND state='settled'
      AND ${within(Prisma.sql`"createdAt"`, r)}
    GROUP BY 1,2`;
}

// A completed task belongs to the channel on the matching final receipt.
// Expose no actor identifiers, proof text, titles, addresses or message bodies.
export function taskQuery({ userId }: Scope, r: AnalyticsRange) {
  return Prisma.sql`SELECT t."updatedAt">=${r.start} AS current,
    CASE WHEN a.actor LIKE 'human:%' THEN 'member'
      WHEN a.actor LIKE 'mcp:%' THEN 'mcp'
      WHEN a.actor LIKE 'internal:%' THEN 'internal'
      ELSE 'other' END AS kind,
    count(*)::int AS n,
    percentile_disc(0.5) WITHIN GROUP (ORDER BY floor(extract(epoch FROM t."updatedAt"-t."createdAt"))::float8)
      FILTER (WHERE t."updatedAt">=t."createdAt") AS seconds
    FROM scalar_sales_tasks t
    JOIN scalar_sales_projects p ON p.id=t."projectId" AND p."userId"=${userId}
    LEFT JOIN scalar_sales_receipts a ON a."taskId"=t.id AND a.revision=t.revision AND a.state='done'
    WHERE t.state='done' AND ${within(Prisma.sql`t."updatedAt"`, r)}
    GROUP BY 1,2`;
}
