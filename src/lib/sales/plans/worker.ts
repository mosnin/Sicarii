import { randomUUID } from "node:crypto";
import type { SalesResearchPlan, SalesResearchRun } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { observed } from "@/lib/admetos/observability";
import { blockedFields } from "../research-access";
import { cacheEnabled, readMatches } from "../research-execution";
import { authorizedOrg, fingerprint, withResearchCaller, type ResearchCaller } from "../research-ledger";
import { routedRead, QuoteExceeded } from "../treg";
import { researchReceipt, object } from "../candidates";
import { insertTasks } from "../work-intake";
import { databaseNow } from "../work-dispatch";
import { audit, changed, checked, issuer, lock, type Tx } from "./control";
import { path, type Action, type Evidence } from "./path";
import { bounds, interval, type Spec } from "./spec";

type Claim = { userId: string; id: string; lease: string; runId: string };
type Port = Parameters<typeof routedRead>[4];
type Reason =
  | "expired"
  | "authorization"
  | "access"
  | "evidence"
  | "review"
  | "project"
  | "budget"
  | "setup"
  | "failed"
  | "changed";
class Stop extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}
const leaseMs = 120000;
const txOptions = { maxWait: 5000, timeout: 10000 };
const worker = "system:research-plan";
const caller = (p: SalesResearchPlan) => ({ userId: p.userId, actor: "internal:" + p.approvedBy });

async function project(tx: Tx, p: SalesResearchPlan) {
  const [row] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM scalar_sales_projects WHERE id=${p.projectId}
    AND "userId"=${p.userId} AND NOT paused FOR UPDATE`;
  if (!row) throw new Stop("project");
  return row.id;
}

async function permission(tx: Tx, p: SalesResearchPlan, now: Date) {
  if (p.status !== "active") throw new Stop("changed");
  if (!p.approvedBy || !p.approvedAt || !p.projectId || p.issuer !== issuer())
    throw new Stop("authorization");
  if (!p.expiresAt || p.expiresAt <= now) throw new Stop("expired");
  const q = checked(p);
  if (p.completed >= q.runs) throw new Stop("expired");
  if (!cacheEnabled()) throw new Stop("setup");
  const orgId = await authorizedOrg(tx, caller(p), false);
  if (orgId !== p.orgId) throw new Stop("authorization");
  const settings = await tx.outreachSettings.findUnique({
    where: { userId: p.userId },
    select: { agentMayBuy: true, agentAccessEnabled: true },
  });
  if (settings && (!settings.agentAccessEnabled || !settings.agentMayBuy)) throw new Stop("access");
  return q;
}

// Only one run is open for one plan. The run stays attached to its original
// ordinal after failover. An unsettled reservation blocks further calls.
async function claim(id: string, userId: string): Promise<Claim | null> {
  return prisma.$transaction(async (tx) => {
    const p = await lock(tx, id, userId);
    const now = await databaseNow(tx);
    if (p.status !== "active" || !p.nextRunAt || p.nextRunAt > now) return null;
    const lease = randomUUID(),
      leaseUntil = new Date(+now + leaseMs),
      ordinal = p.completed + 1;
    const before = await tx.salesResearchRun.findUnique({
      where: { planId_ordinal: { planId: id, ordinal } },
    });
    if (before?.finishedAt || (before?.leaseUntil && before.leaseUntil > now)) return null;
    const run = before
      ? await tx.salesResearchRun.update({ where: { id: before.id }, data: { lease, leaseUntil } })
      : await tx.salesResearchRun.create({
          data: { planId: id, ordinal, lease, leaseUntil, startedAt: now },
        });
    await tx.salesResearchPlan.update({ where: { id }, data: { nextRunAt: leaseUntil } });
    return { id, userId, runId: run.id, lease };
  }, txOptions);
}
async function owned(tx: Tx, claim: Claim) {
  const p = await lock(tx, claim.id, claim.userId);
  const run = await tx.salesResearchRun.findUnique({ where: { id: claim.runId } });
  if (
    !run ||
    run.planId !== p.id ||
    p.status !== "active" ||
    run.finishedAt ||
    run.lease !== claim.lease ||
    run.ordinal !== p.completed + 1 ||
    !run.leaseUntil
  )
    throw new Stop("changed");
  return { p, run };
}

async function evidence(tx: Tx, p: SalesResearchPlan, run: SalesResearchRun, q: Spec) {
  const steps = await tx.salesResearchStep.findMany({ where: { runId: run.id }, include: { request: true } });
  const results = new Map<string, Evidence>();
  const domains = new Set<string>(),
    emails = new Set<string>();
  if (q.domain) domains.add(q.domain);
  let spent = 0;
  let deadline = Infinity;
  for (const { slot, request: r } of steps) {
    if (
      r.userId !== p.userId ||
      r.orgId !== p.orgId ||
      !r.delegated ||
      r.state !== "settled" ||
      r.costMicros === null ||
      r.costMicros < 0 ||
      r.costMicros > r.ceilingMicros ||
      !r.receiptId ||
      r.reason === "operator_reconciled" ||
      r.ceilingMicros > q.maxCallMicros
    )
      throw new Stop("review");
    const receipt = readMatches(r);
    if (!receipt || !r.purgeAt) throw new Stop("evidence");
    deadline = Math.min(deadline, +r.purgeAt);
    if (receipt.kind === "company") {
      results.set(slot, { companies: receipt.preview.companies });
      for (const a of receipt.preview.companies) domains.add(a.domain);
    } else if (receipt.kind === "person") {
      results.set(slot, { people: receipt.preview.people });
      for (const person of receipt.preview.people) {
        domains.add(person.domain);
        if (person.email) emails.add(person.email);
      }
    } else throw new Stop("evidence");
    spent += r.costMicros;
  }
  const blocked = await blockedFields(tx, p.userId, [...domains], [...emails]);
  const next = path(q, results, blocked);
  const limits = bounds(q);
  if (spent > limits.maxMicros || steps.length > limits.steps) throw new Stop("review");
  const ceiling = Math.min(q.maxCallMicros, limits.maxMicros - spent);
  return { next, ceiling, deadline };
}

async function snapshot(tx: Tx, who: Claim) {
  const { p, run } = await owned(tx, who);
  const projectId = await project(tx, p);
  const now = await databaseNow(tx);
  if (!run.leaseUntil || run.leaseUntil <= now) throw new Stop("changed");
  const q = await permission(tx, p, now);
  const state = await evidence(tx, p, run, q);
  return { p, run, projectId, q, now, ...state };
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>;

async function complete(tx: Tx, s: Snapshot) {
  const { p, run, projectId, next, q, deadline, now } = s;
  const reason = next.action ? "budget" : next.reviews.length ? "matched" : "empty";
  const tasks = next.reviews.map(({ slot, profiles }, index) => ({
    key: "treg:" + run.id + ":" + slot,
    kind: "review" as const,
    title: `Review Treg run ${run.ordinal}, account ${index + 1}${profiles ? " (" + profiles + (profiles === 1 ? " person" : " people") + ")" : ""}`,
    dueAt: new Date(deadline).toISOString(),
  }));
  if (tasks.length) {
    const created = await insertTasks(tx, worker, { projectId, tasks });
    if (created.added !== tasks.length) throw new Stop("project");
    const saved = await tx.salesTask.findMany({
      where: { projectId, requestKey: { in: tasks.map((t) => t.key) } },
      select: { requestKey: true, id: true },
    });
    const ids = new Map(saved.map((t) => [t.requestKey, t.id]));
    for (const [i, task] of tasks.entries()) {
      const taskId = ids.get(task.key);
      if (!taskId) throw new Stop("project");
      await tx.salesResearchStep.update({
        where: { runId_slot: { runId: run.id, slot: next.reviews[i].slot } },
        data: { taskId },
      });
    }
    await tx.salesProject.update({ where: { id: projectId }, data: { updatedAt: now } });
  }
  await tx.salesResearchRun.update({
    where: { id: run.id },
    data: {
      lease: null,
      leaseUntil: null,
      finishedAt: now,
      matched: next.people,
      companies: next.companies,
      reviews: tasks.length,
      reason,
    },
  });
  const nextRunAt = new Date(+now + interval(q));
  const done = run.ordinal >= q.runs;
  const expired = !done && (!p.expiresAt || nextRunAt >= p.expiresAt);
  const after = await tx.salesResearchPlan.update({
    where: { id: p.id },
    data: {
      completed: run.ordinal,
      status: done ? "complete" : expired ? "paused" : "active",
      nextRunAt: done || expired ? null : nextRunAt,
      reason: expired ? "expired" : reason,
      revision: { increment: 1 },
    },
  });
  await audit(tx, after, worker, "finished");
  return { state: "finished" as const, reviews: tasks.length };
}

function canonical(a: Action, ceiling: number) {
  return fingerprint({
    method: "POST",
    path: "/v1/catalog/call",
    body: { tool: a.tool, arguments: a.args, maxCostMicros: ceiling },
  });
}

function delegation(
  who: Claim,
  p: SalesResearchPlan,
  a: Action,
  ceiling: number,
  quote: () => number,
): ResearchCaller {
  return {
    ...caller(p),
    schedule: {
      runId: who.runId,
      slot: a.slot,
      before: async (tx) => {
        // Acquire plan and project locks before membership and research locks.
        const current = await owned(tx, who);
        await project(tx, current.p);
      },
      validate: async (tx, req) => {
        // Redo the entire choice at the instant of reservation. Never trust
        // a preflight result or accept a different wire request from an adapter.
        const s = await snapshot(tx, who);
        const active = s.next.action;
        if (
          !active ||
          active.slot !== a.slot ||
          s.p.approvedBy !== p.approvedBy ||
          req.orgId !== p.orgId ||
          s.ceiling !== ceiling ||
          req.ceilingMicros > ceiling ||
          req.ceilingMicros !== quote() ||
          req.operation !== active.tool ||
          canonical(active, req.ceilingMicros) !== req.fingerprint
        )
          throw new Stop("review");
      },
    },
  };
}

async function advance(who: Claim, port?: Port) {
  const step = await prisma.$transaction(async (tx) => {
    const s = await snapshot(tx, who);
    if (!s.next.action || s.ceiling === 0) return complete(tx, s);
    return {
      state: "dispatch" as const,
      action: s.next.action,
      p: s.p,
      ceiling: s.ceiling,
      maxCall: s.q.maxCallMicros,
    };
  }, txOptions);
  if (step.state === "finished") return step;
  const { action: a, p, ceiling } = step;
  try {
    let quoted = 0;
    const response = await withResearchCaller(
      delegation(who, p, a, ceiling, () => quoted),
      () =>
        routedRead(
          p.userId,
          a.tool,
          a.args,
          {
            maxCostMicros: ceiling,
            capAtQuote: (n) => {
              quoted = n;
            },
          },
          port,
        ),
    );
    const { operationId, receipt } = researchReceipt(object(response));
    const committed = await prisma.salesResearchStep.findUnique({
      where: { runId_slot: { runId: who.runId, slot: a.slot } },
      select: { requestId: true, request: { select: { receiptId: true, costMicros: true, state: true } } },
    });
    if (
      !committed ||
      committed.requestId !== operationId ||
      committed.request.state !== "settled" ||
      committed.request.receiptId !== receipt.id ||
      committed.request.costMicros !== receipt.costMicros
    )
      throw new Stop("review");
  } catch (error) {
    if (!(error instanceof QuoteExceeded)) throw error;
    if (error.quotedMicros > step.maxCall) throw new Stop("budget");
    return prisma.$transaction(async (tx) => {
      const s = await snapshot(tx, who);
      if (s.next.action?.slot !== a.slot || s.ceiling !== ceiling) throw new Stop("review");
      return complete(tx, s);
    }, txOptions);
  }
  return { state: "progress" as const };
}

async function endClaim(who: Claim, reason?: Reason) {
  return prisma.$transaction(async (tx) => {
    const { p, run } = await owned(tx, who);
    const now = await databaseNow(tx);
    if (!run.leaseUntil || run.leaseUntil <= now) return "stale" as const;
    await tx.salesResearchRun.update({ where: { id: run.id }, data: { lease: null, leaseUntil: null } });
    if (reason) {
      const paused = await tx.salesResearchPlan.update({
        where: { id: p.id },
        data: {
          status: "paused",
          nextRunAt: null,
          reason,
          revision: { increment: 1 },
        },
      });
      await audit(tx, paused, worker, "stopped");
      return "paused" as const;
    }
    await tx.salesResearchPlan.update({ where: { id: p.id }, data: { nextRunAt: now } });
    await changed(tx, p.userId);
    return "progress" as const;
  }, txOptions);
}

// Every invocation is bounded. The caller gets no provider text, customer
// data or credentials. A framework retry reconstructs from committed receipts.
export async function runPlan(id: string, userId: string, port?: Port, limit = 4) {
  const who = await claim(id, userId);
  if (!who) return { state: "skipped" as const };
  let reason: Reason | undefined;
  try {
    const start = performance.now();
    for (let i = 0; i < Math.min(6, Math.max(1, limit)) && performance.now() - start < 12000; i++) {
      const result = await observed("scalar.research.step", () => advance(who, port));
      if (result.state === "finished") return result;
    }
  } catch (e) {
    if (e instanceof Stop && e.reason === "changed") return { state: "stale" as const };
    reason =
      e instanceof Stop
        ? e.reason
        : e instanceof OpError && e.status === 403
          ? "authorization"
          : e instanceof OpError && e.status === 409
            ? "review"
            : "failed";
  }
  try {
    return { state: await endClaim(who, reason) };
  } catch (e) {
    if (e instanceof Stop && e.reason === "changed") return { state: "stale" as const };
    throw e;
  }
}

// One due plan per workspace per batch. Requeue partial work at the back,
// ordered by database time. The output is suitable for an Inngest checkpoint.
// Opaque IDs only. Claims and permissions are checked again on execution.
export async function duePlans() {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM (
      SELECT DISTINCT ON ("userId") id, "nextRunAt" AS due
        FROM scalar_research_plans
       WHERE status='active' AND "nextRunAt" <= statement_timestamp() AT TIME ZONE 'UTC'
       ORDER BY "userId","nextRunAt",id
    ) candidates ORDER BY due,id LIMIT 32`;
  return rows.map((r) => r.id);
}
export async function scheduledPlan(id: string) {
  return observed("scalar.research.schedule", async () => {
    const plan = await prisma.salesResearchPlan.findUnique({ where: { id }, select: { userId: true } });
    if (!plan) return { state: "skipped" as const };
    return runPlan(id, plan.userId);
  });
}
