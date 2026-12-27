import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma, SalesResearchRequest } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { prisma } from "@/lib/prisma";
import { readSnapshot } from "./snapshot";
import { authorizeWork, lockMembership, withdrawSchedules } from "./authority";
import { lockResearchProject, validateReservation } from "./research-lease";
import type { ResearchJob } from "./research-spec";
import { audience } from "./live";

export const limits = z
  .object({
    revision: z.number().int().nonnegative(),
    dailyMicros: z.number().int().min(0).max(2_000_000_000).nullable(),
    agentDailyMicros: z.number().int().min(0).max(2_000_000_000),
    maxCallMicros: z.number().int().min(1).max(250_000),
  })
  .strict()
  .refine((s) => s.dailyMicros === null || s.agentDailyMicros <= s.dailyMicros, {
    message: "The agent allowance cannot exceed the workspace limit.",
  });
export const reconcile = z
  .object({
    id: z.string().uuid(),
    costMicros: z.number().int().min(0).max(250_000),
    evidence: z
      .string()
      .trim()
      .regex(/^[A-Za-z][A-Za-z0-9_.:-]{5,127}$/),
    confirmed: z.literal(true),
  })
  .strict();
export const requestKey = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/);
export const ticket = z.object({ id: z.string().uuid() });
export type ResearchCaller = {
  userId: string;
  actor: string;
  job?: ResearchJob;
  // Supplied only inside the scheduled worker. The second check runs after
  // membership and budget locks, directly before creating the reservation.
  schedule?: {
    runId: string;
    slot: string;
    before: (tx: Tx) => Promise<void>;
    validate: (tx: Tx, input: Reservation) => Promise<void>;
  };
};
const current = new AsyncLocalStorage<ResearchCaller>();
export function withResearchCaller<T>(caller: ResearchCaller, fn: () => T): T {
  return current.run(caller, fn);
}
export function researchCaller(userId: string): ResearchCaller {
  const c = current.getStore();
  if (!c || c.userId !== userId) throw new OpError("Research needs a verified workspace actor.", 403);
  return c;
}

type Tx = Prisma.TransactionClient;
export const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const policyFields = {
  dailyMicros: true,
  agentDailyMicros: true,
  maxCallMicros: true,
  revision: true,
} as const;
const initial = { dailyMicros: null, agentDailyMicros: 0, maxCallMicros: 250000, revision: 0 };
const pending = ["reserved", "running", "uncertain"];
const dayStart = (now = new Date()) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

// The database serializes short decisions, never provider I/O. Request identity
// survives retries and replicas and is independent of object property order.
export function fingerprint(value: unknown) {
  const encoded = JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v))
      return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return v;
  });
  if (!encoded || Buffer.byteLength(encoded) > 128 * 1024)
    throw new OpError("Narrow the research input.", 413);
  return hash(encoded);
}

export async function authorizedOrg(tx: Tx, c: ResearchCaller, admin: boolean) {
  const mapping = await authorizeWork(tx, c, admin);
  if (!mapping || mapping.issuer !== process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, ""))
    throw new OpError("Original Admetos workspace unavailable.", 403);
  return mapping.orgId;
}

async function lock(tx: Tx, c: ResearchCaller, requestedOrg?: string) {
  const org = await authorizedOrg(tx, c, requestedOrg === undefined || c.actor.startsWith("human:"));
  if (requestedOrg !== undefined && org !== requestedOrg)
    throw new OpError("Admetos organization changed.", 403);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"scalar:research:" + c.userId},0))`;
}

async function usage(tx: Tx, userId: string, from: Date) {
  // Carry unresolved holds over midnight. Settled spend belongs to the day
  // on which it was authorized, matching the original budget reservation.
  const groups = await tx.salesResearchRequest.groupBy({
    by: ["state", "delegated"],
    where: { userId, OR: [{ state: "settled", createdAt: { gte: from } }, { state: { in: pending } }] },
    _sum: { ceilingMicros: true, costMicros: true },
    _count: { _all: true },
  });
  const u = { spent: 0, held: 0, agentSpent: 0, agentHeld: 0, unresolved: 0 };
  for (const group of groups) {
    if (group.state === "settled") {
      const paid = group._sum.costMicros ?? 0;
      u.spent += paid;
      if (group.delegated) u.agentSpent += paid;
    } else {
      const reserved = group._sum.ceilingMicros ?? 0;
      u.held += reserved;
      if (group.delegated) u.agentHeld += reserved;
      u.unresolved += group._count._all;
    }
  }
  return u;
}

export const historyFilter = z.object({
  state: z.enum(["all", "pending", "matches"]).default("all"),
  cursor: z.string().uuid().optional(),
});
export async function history(c: ResearchCaller, filter: z.infer<typeof historyFilter>) {
  return prisma.$transaction(async (tx) => {
    const orgId = await authorizedOrg(tx, c, true);
    const where = { userId: c.userId, orgId };
    const before = filter.cursor
      ? await tx.salesResearchRequest.findFirst({
          where: { ...where, id: filter.cursor },
          select: { createdAt: true, id: true },
        })
      : null;
    if (filter.cursor && !before) throw new OpError("Invalid history position.");
    const rows = await tx.salesResearchRequest.findMany({
      where: {
        ...where,
        ...(before
          ? {
              OR: [
                { createdAt: { lt: before.createdAt } },
                { createdAt: before.createdAt, id: { lt: before.id } },
              ],
            }
          : {}),
        ...(filter.state === "pending"
          ? { state: { in: pending } }
          : filter.state === "matches"
            ? { purgeAt: { gt: new Date() } }
            : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 26,
      select: {
        id: true,
        operation: true,
        delegated: true,
        state: true,
        ceilingMicros: true,
        costMicros: true,
        receiptId: true,
        startReceiptId: true,
        remoteTaskId: true,
        purgeAt: true,
        reason: true,
        createdAt: true,
        updatedAt: true,
        policyVersion: true,
        _count: { select: { imports: true, accounts: true } },
      },
    });
    return { items: rows.slice(0, 25), next: rows.length > 25 ? rows[24].id : null };
  });
}

const policyOf = async (tx: Tx, userId: string) =>
  (await tx.salesResearchPolicy.findUnique({ where: { userId }, select: policyFields })) ?? initial;

async function snapshot(tx: Tx, userId: string) {
  const from = dayStart();
  const u = await usage(tx, userId, from);
  const policy = await policyOf(tx, userId);
  const remaining = policy.dailyMicros == null ? null : Math.max(0, policy.dailyMicros - u.spent - u.held);
  const agentRemaining = Math.min(
    remaining ?? Number.MAX_SAFE_INTEGER,
    Math.max(0, policy.agentDailyMicros - u.agentSpent - u.agentHeld),
  );
  return { from, policy, ...u, remaining, agentRemaining };
}

export async function researchSummary(c: ResearchCaller, admin = false) {
  return readSnapshot(async (tx) => {
    await authorizedOrg(tx, c, admin);
    const summary = await snapshot(tx, c.userId);
    if (admin) return summary;
    const { agentRemaining, policy, from } = summary;
    return { agentRemaining, maxCallMicros: policy.maxCallMicros, from };
  });
}

// Reveal only what fits the shared agent allowance. This estimate is never
// sufficient authority to reserve funds or evidence of wallet availability.
export async function agentCapacity(tx: Tx, c: ResearchCaller, ceiling: number, requested: number) {
  await authorizedOrg(tx, c, c.actor.startsWith("human:"));
  const { agentRemaining, policy } = await snapshot(tx, c.userId);
  const perCallAllowed = ceiling <= policy.maxCallMicros;
  const fits = perCallAllowed ? Math.min(requested, Math.floor(agentRemaining / ceiling)) : 0;
  return { perCallAllowed, maxCallMicros: policy.maxCallMicros, fits, waiting: requested - fits };
}

async function invalidate(tx: Tx, userId: string) {
  if (process.env.SCALAR_LIVE_POSTGRES_URL)
    await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(userId)})`;
}
export async function configureResearch(c: ResearchCaller, input: z.infer<typeof limits>) {
  const { revision, ...data } = limits.parse(input);
  return prisma.$transaction(async (tx) => {
    if (data.agentDailyMicros === 0) await lockMembership(tx, c.userId);
    await lock(tx, c);
    const policy = await policyOf(tx, c.userId);
    if (policy.revision !== revision) throw new OpError("Limits changed. Refresh before saving.", 409);
    const updated = await tx.salesResearchPolicy.upsert({
      where: { userId: c.userId },
      create: { userId: c.userId, ...data, revision: 1 },
      update: { ...data, revision: { increment: 1 } },
      select: policyFields,
    });
    await tx.salesResearchDecision.create({
      data: {
        userId: c.userId,
        actorId: c.actor,
        action: "limits",
        revision: updated.revision,
        changes: { before: policy, after: updated },
      },
    });
    if (data.agentDailyMicros === 0) await withdrawSchedules(tx, c.userId);
    await invalidate(tx, c.userId);
    return updated;
  });
}

export type Reservation = {
  operation: string;
  orgId: string;
  requestKey?: string;
  fingerprint: string;
  ceilingMicros: number;
};
export async function reserve(c: ResearchCaller, q: Reservation) {
  if (!Number.isSafeInteger(q.ceilingMicros) || q.ceilingMicros <= 0 || q.ceilingMicros > 250_000)
    throw new OpError("Supply a ceiling from 1 to 250000 micro-USD.");
  if (q.requestKey !== undefined && !requestKey.safeParse(q.requestKey).success)
    throw new OpError("Invalid research request key.");
  const actorHash = hash(c.userId + "|" + c.actor);
  const delegated = !c.actor.startsWith("human:");
  return prisma.$transaction(
    async (tx) => {
      if (c.schedule && (c.job || !c.actor.startsWith("internal:")))
        throw new OpError("Research schedule requires a verified worker.", 403);
      if (c.schedule) await c.schedule.before(tx);
      if (c.job) await lockResearchProject(tx, c.userId, c.job.projectId);
      await lock(tx, c, q.orgId);
      if (c.schedule) await c.schedule.validate(tx, q);
      if (c.job) await validateReservation(tx, c, c.job, q);
      const from = dayStart();
      const keyHash = hash(
        c.schedule
          ? "scheduled-research:" + c.schedule.runId + ":" + c.schedule.slot
          : c.job
            ? "project-research:" + c.job.taskId + ":" + c.job.revision
            : q.requestKey
              ? "key:" + q.requestKey
              : [from.toISOString(), actorHash, q.fingerprint].join("|"),
      );
      const before = await tx.salesResearchRequest.findUnique({
        where: { userId_keyHash: { userId: c.userId, keyHash } },
      });
      if (before) {
        if (
          before.fingerprint !== q.fingerprint ||
          before.actorHash !== actorHash ||
          before.orgId !== q.orgId ||
          before.operation !== q.operation ||
          before.ceilingMicros !== q.ceilingMicros
        )
          throw new OpError("Request key belongs to a different operation or actor.", 409);
        return { row: before, fresh: false };
      }
      const policy = await policyOf(tx, c.userId);
      if (q.ceilingMicros > policy.maxCallMicros)
        throw new OpError("Over the workspace per-call ceiling.", 409);
      if (delegated && policy.agentDailyMicros === 0)
        throw new OpError("A workspace admin must authorize the daily agent research allowance.", 403);
      const u = await usage(tx, c.userId, from);
      if (policy.dailyMicros !== null && u.spent + u.held + q.ceilingMicros > policy.dailyMicros)
        throw new OpError(
          "The workspace research limit includes unsettled holds. Reduce the ceiling or review usage.",
          409,
        );
      if (delegated && u.agentSpent + u.agentHeld + q.ceilingMicros > policy.agentDailyMicros)
        throw new OpError("Daily agent research allowance exhausted or reserved.", 409);
      const row = await tx.salesResearchRequest.create({
        data: {
          userId: c.userId,
          orgId: q.orgId,
          actorHash,
          keyHash,
          fingerprint: q.fingerprint,
          operation: q.operation,
          delegated,
          ...(c.job ? { workTaskId: c.job.taskId, workRevision: c.job.revision } : {}),
          policyVersion: policy.revision,
          ceilingMicros: q.ceilingMicros,
          state: "reserved",
        },
      });
      if (c.schedule)
        await tx.salesResearchStep.create({
          data: { runId: c.schedule.runId, slot: c.schedule.slot, requestId: row.id },
        });
      await invalidate(tx, c.userId);
      return { row, fresh: true };
    },
    { maxWait: 5000, timeout: 10000 },
  );
}

// Only a validated receipt or an explicit refusal can free reserved money.
// A missing answer leaves the entire ceiling encumbered until reconciliation.
type Result =
  | { state: "released" | "uncertain"; reason: string }
  | {
      state: "settled" | "running";
      receiptId: string;
      costMicros: number | null;
      remoteTaskId?: string;
      sealedResult?: string;
      purgeAt?: Date;
    };
export async function settle(row: SalesResearchRequest, data: Result) {
  return prisma.$transaction(async (tx) => {
    const changed = await tx.salesResearchRequest.updateMany({
      where: { id: row.id, userId: row.userId, state: row.state },
      data: {
        ...data,
        ...(data.state === "running"
          ? { startReceiptId: data.receiptId, pollAfter: new Date(Date.now() + 60_000) }
          : { pollAfter: null }),
      },
    });
    if (changed.count !== 1) throw new OpError("Research status changed. Check the existing receipt.", 409);
    await invalidate(tx, row.userId);
  });
}

export function reconcileResearch(c: ResearchCaller, input: z.infer<typeof reconcile>) {
  const q = reconcile.parse(input);
  return prisma.$transaction(async (tx) => {
    await lock(tx, c);
    const row = await tx.salesResearchRequest.findFirst({ where: { userId: c.userId, id: q.id } });
    const stale =
      row &&
      ((row.state === "reserved" && Date.now() - row.createdAt.getTime() >= 120_000) ||
        (row.state === "running" && Date.now() - row.createdAt.getTime() >= 24 * 60 * 60 * 1000));
    if (!row || (!stale && row.state !== "uncertain"))
      throw new OpError("Only an uncertain request or an abandoned reservation can be reconciled.", 409);
    if (q.costMicros > row.ceilingMicros)
      throw new OpError("Charge exceeds the reservation. Escalate in Admetos.", 409);
    const update = await tx.salesResearchRequest.updateMany({
      where: { id: q.id, userId: c.userId, state: row.state },
      data: { state: "settled", costMicros: q.costMicros, reason: "operator_reconciled", pollAfter: null },
    });
    if (update.count !== 1) throw new OpError("Settlement already recorded.", 409);
    await tx.salesResearchDecision.create({
      data: {
        userId: c.userId,
        actorId: c.actor,
        action: "reconcile",
        operation: q.id,
        evidence: q.evidence,
        changes: { before: row.state, ceilingMicros: row.ceilingMicros, costMicros: q.costMicros },
      },
    });
    await invalidate(tx, c.userId);
    return { id: q.id, state: "settled", costMicros: q.costMicros };
  });
}
