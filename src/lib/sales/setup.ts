import type { Prisma } from "@/generated/prisma/client";
import { serviceChecks } from "@/lib/admetos/service-checks";
import { consumerConfig } from "@/lib/admetos/bus";
import { inspectSubscriptions, localCoverage } from "@/lib/admetos/subscriptions";
import { deploymentPlan } from "@/lib/deployment";
import { rateLimitBackend } from "@/lib/env-doctor";
import { OpError } from "@/lib/op-error";
import manifest from "../../../public/.well-known/admetos-app.json";
import { graphConfigured } from "./graph";
import { authorizedOrg } from "./research-ledger";
import { readSnapshot } from "./snapshot";
import { databaseNow } from "./work-dispatch";

type Admin = { userId: string; actorId: string };
type Signals = {
  agentAccess: boolean;
  mayBuy: boolean;
  paused: boolean;
  wallet: string;
  incoming: boolean;
  outgoing: boolean;
  dropped: boolean;
  overdue: boolean;
  gateway: boolean;
  assistant: boolean;
  captured: boolean;
  manual: boolean;
  research: boolean;
  delegated: boolean;
  allowance: boolean;
  researchReview: boolean;
  mail: boolean;
  sync: boolean;
  mailFailure: boolean;
  mailPending:boolean;
  unclassified:boolean;
  graph: boolean;
  mirrored: boolean;
};

function org(tx: Prisma.TransactionClient, c: Admin) {
  return authorizedOrg(tx, { userId: c.userId, actor: "human:" + c.actorId }, true);
}

function subscriptions(tx: Prisma.TransactionClient, orgId: string) {
  return tx.admetosSubscription.findMany({
    where: { orgId },
    select: {
      subscriptionId: true,
      filter: true,
      endpoint: true,
      sealedSecret: true,
    },
  });
}

export async function publicServiceHistory(c: Admin) {
  const orgId = await readSnapshot((tx) => org(tx, c));
  const report = await serviceChecks();
  const current = await readSnapshot((tx) => org(tx, c));
  if (current !== orgId) throw new OpError("The organization changed. Reload Scalar.", 403);
  return report;
}

export async function checkBus(c: Admin) {
  const orgId = await readSnapshot((tx) => org(tx, c));
  const cfg = consumerConfig();
  if (!cfg) throw new OpError("Events is not configured on this deployment.", 503);
  // Do not hold a connection or membership lock while waiting on another service.
  const status = await inspectSubscriptions(cfg, orgId, () =>
    readSnapshot(async (tx) => {
      if ((await org(tx, c)) !== orgId) throw new OpError("The organization changed. Reload Scalar.", 403);
      return subscriptions(tx, orgId);
    }),
  );
  if (!status)
    throw new OpError("Could not confirm subscriptions. Check the installation and Events grant.", 502);
  return status;
}

// A single tenant snapshot. Only a current human administrator may see this
// report. No network I/O and no records or monetary amounts in the result.
export function workspaceSetup(c: Admin) {
  return readSnapshot(async (tx) => {
    const orgId = await org(tx, c);
    const { userId } = c;
    const now = await databaseNow(tx);
    const ago = (ms: number) => new Date(+now - ms);
    const from = ago(86_400_000);
    const issuer = process.env.ADMETOS_ISSUER!.trim().replace(/\/+$/, "");
    const [s] = await tx.$queryRaw<Signals[]>`
    SELECT
      coalesce(o."agentAccessEnabled",true) AS "agentAccess",
      coalesce(o."agentMayBuy",true) AS "mayBuy",
      coalesce(o."sendingPaused",false) AS paused,
      u."walletState" AS wallet,
      EXISTS(SELECT 1 FROM admetos_inbound_events WHERE "orgId"=${orgId}
        AND "createdAt" BETWEEN ${from} AND ${now}) AS incoming,
      EXISTS(SELECT 1 FROM admetos_outbox WHERE "orgId"=${orgId}
        AND "publishedAt" BETWEEN ${from} AND ${now} AND "droppedAt" IS NULL) AS outgoing,
      EXISTS(SELECT 1 FROM admetos_outbox WHERE "orgId"=${orgId}
        AND "publishedAt" IS NULL AND "droppedAt" IS NOT NULL) AS dropped,
      EXISTS(SELECT 1 FROM admetos_outbox WHERE "orgId"=${orgId} AND "publishedAt" IS NULL
        AND "droppedAt" IS NULL AND "createdAt" < ${ago(300_000)}) AS overdue,
      EXISTS(SELECT 1 FROM agent_call_logs WHERE "userId"=${userId} AND "createdAt" BETWEEN ${from} AND ${now}
        AND surface='mcp' AND "actorId" ~ '^admetos:agt_[A-Za-z0-9_]{8,64}$'
        AND allowed AND outcome='succeeded') AS gateway,
      EXISTS(SELECT 1 FROM agent_call_logs WHERE "userId"=${userId} AND "createdAt" BETWEEN ${from} AND ${now}
        AND surface='internal' AND tool<>'internal_agent' AND allowed AND outcome='succeeded') AS assistant,
      EXISTS(SELECT 1 FROM scalar_sales_meters WHERE "userId"=${userId} AND "orgId"=${orgId} AND issuer=${issuer}
        AND "updatedAt" BETWEEN ${from} AND ${now} AND state='paid' AND units>0 AND price>0
        AND "holdId" ~ '^hld_[A-Za-z0-9]{24}$' AND "ledgerId" ~ '^led_[A-Za-z0-9]{24}$') AS captured,
      EXISTS(SELECT 1 FROM scalar_sales_meters WHERE "userId"=${userId} AND state='review') AS manual,
      research.*,
      coalesce(p."agentDailyMicros">0 AND p."maxCallMicros">0 AND (p."dailyMicros" IS NULL OR p."dailyMicros">0),false) AS allowance,
      EXISTS(SELECT 1 FROM scalar_research_requests WHERE "userId"=${userId} AND "orgId"=${orgId}
        AND (state='uncertain' OR (state='reserved' AND "createdAt"<=${ago(120_000)})
          OR (state='running' AND "createdAt"<=${ago(86_400_000)}))) AS "researchReview",
      EXISTS(SELECT 1 FROM scalar_outreach_mailboxes WHERE "userId"=${userId} AND status='ACTIVE') AS mail,
      EXISTS(SELECT 1 FROM scalar_outreach_mailboxes WHERE "userId"=${userId}
        AND status='ACTIVE' AND "readFailures"=0 AND "syncPendingSince" IS NULL
        AND "lastSyncedAt" BETWEEN ${ago(30*60_000)} AND ${now}) AS sync,
      EXISTS(SELECT 1 FROM scalar_outreach_mailboxes WHERE "userId"=${userId}
        AND status='ACTIVE' AND "syncPendingSince" IS NOT NULL) AS "mailPending",
      EXISTS(SELECT 1 FROM scalar_outreach_messages WHERE "userId"=${userId}
        AND direction='INBOUND' AND intent IS NULL) AS unclassified,
      EXISTS(SELECT 1 FROM scalar_outreach_mailboxes WHERE "userId"=${userId}
        AND status='ACTIVE' AND "readFailures">0) AS "mailFailure",
      coalesce(g.enabled,false) AS graph, coalesce(g."lastSyncAt" BETWEEN ${from} AND ${now},false) AS mirrored
    FROM users u LEFT JOIN outreach_settings o ON o."userId"=u.id
      LEFT JOIN scalar_research_policies p ON p."userId"=u.id
      LEFT JOIN scalar_sales_graph_spaces g ON g."userId"=u.id
    CROSS JOIN (
      SELECT count(*)>0 AS research, coalesce(bool_or(delegated),false) AS delegated
      FROM scalar_research_requests WHERE "userId"=${userId} AND "orgId"=${orgId}
        AND "updatedAt" BETWEEN ${from} AND ${now} AND state='settled' AND "costMicros" BETWEEN 0 AND "ceilingMicros"
        AND "receiptId" ~ '^rsr_[A-Za-z0-9_]{8,64}$' AND reason IS DISTINCT FROM 'operator_reconciled'
        AND operation IN ('treg.people.search','treg.people.enrich','treg.companies.search',
          'treg.companies.enrich','treg.people.email.find','treg.people.email.verify')
    ) research
    WHERE u.id=${userId}`;
    if (!s) throw new OpError("Workspace unavailable.", 403);
    const local = localCoverage(consumerConfig(), orgId, await subscriptions(tx, orgId));
    const env = process.env;
    const plan = deploymentPlan(env, rateLimitBackend({ ...env, NODE_ENV: "production" }), manifest.homepage);
    return {
      asOf: now,
      signals: s,
      local,
      graphConfigured: graphConfigured(),
      issues: plan.issues.filter((i) => plan.profiles.platform.missing.includes(i.id)),
    };
  });
}
