// Budgeted Autopilot - shared, userId-scoped ops for propose/approve/pause and
// the budget guard that lets a plan run unsupervised without ever exceeding
// its approved credit ceiling. Follows the exact conventions of
// crm-operations.ts: every function takes userId first and ownership-checks
// via findUnique + `if (!row || row.userId !== userId) throw new OpError(...)`.
//
// The plan's credit ceiling is an ADDITIONAL cap layered on top of the real
// credit meter (src/lib/credits.ts). Approving a plan never grants credits; it
// only bounds how much of the user's real balance the autopilot loop may spend,
// per category, per window. Real credits are still debited by the underlying
// ops (findCompanies, enrichEntity, ...) exactly as they always were - this
// module never calls spendCredits itself, it only measures and caps it.

import { Prisma, type AutopilotCategory, type AutopilotStatus } from "@/generated/prisma/client";
import { measureSpend } from "@/lib/wallet/context";
import { authorizeWork } from "@/lib/sales/authority";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/crm-operations";
import type { ActivityActor } from "@/lib/crm-operations";

export const AUTOPILOT_CATEGORIES = ["discovery", "enrichment", "outreach", "other"] as const;
export type Category = (typeof AUTOPILOT_CATEGORIES)[number];

const CADENCES = ["hourly", "daily", "weekly"] as const;
export type Cadence = (typeof CADENCES)[number];

const CADENCE_MS: Record<Cadence, number> = {
  hourly: 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

// Statuses that mean "not currently running" - the set an approve call may
// transition FROM. A plan already active/approved cannot be re-approved.
const APPROVABLE_FROM = new Set<AutopilotStatus>(["draft", "paused", "exhausted"]);
// Statuses a pause call may transition FROM.
const PAUSABLE_FROM = new Set<AutopilotStatus>(["approved", "active"]);

export function isCadence(v: unknown): v is Cadence {
  return typeof v === "string" && (CADENCES as readonly string[]).includes(v);
}

function cadenceMs(cadence: string): number {
  return CADENCE_MS[(isCadence(cadence) ? cadence : "weekly") as Cadence];
}

/* ------------------------------- Propose ------------------------------ */

export interface ProposeAllocations {
  discovery?: number;
  enrichment?: number;
  outreach?: number;
  other?: number;
}

export interface ProposeInput {
  name: string;
  cadence?: string;
  totalCredits: number;
  allocations: ProposeAllocations;
  discoveryQuery?: string | null;
}

/** Create a draft plan (never runnable until a human approves it). An agent
 *  proposing a plan can never set its own status - it is always born "draft". */
export async function proposeAutopilotPlan(userId: string, input: ProposeInput) {
  if (!input.name?.trim()) throw new OpError("name is required", 400);
  if (!Number.isInteger(input.totalCredits) || input.totalCredits <= 0)
    throw new OpError("totalCredits must be a positive integer", 400);

  const allocations = AUTOPILOT_CATEGORIES.map((category) => ({
    category,
    allocated: Math.max(0, Math.trunc(input.allocations[category] ?? 0)),
  }));
  const sum = allocations.reduce((s, a) => s + a.allocated, 0);
  if (sum !== input.totalCredits) {
    throw new OpError(`allocations (${sum}) must sum exactly to totalCredits (${input.totalCredits})`, 400);
  }
  if (sum === 0) throw new OpError("at least one category must have a nonzero allocation", 400);

  const cadence = isCadence(input.cadence) ? input.cadence : "weekly";

  return prisma.autopilotPlan.create({
    data: {
      userId,
      name: input.name.trim().slice(0, 200),
      cadence,
      totalCredits: input.totalCredits,
      discoveryQuery: input.discoveryQuery?.trim() || null,
      status: "draft",
      allocations: { create: allocations },
    },
    include: { allocations: true },
  });
}

/* -------------------------------- Reads -------------------------------- */

export function listAutopilotPlans(userId: string, limit?: number) {
  return prisma.autopilotPlan.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    include: {
      allocations: { orderBy: { category: "asc" } },
      runs: { orderBy: { createdAt: "desc" }, take: 20 },
    },
    take: Math.min(Math.max(limit ?? 20, 1), 50),
  });
}

export async function getAutopilotPlan(userId: string, id: string) {
  const plan = await prisma.autopilotPlan.findUnique({
    where: { id },
    include: {
      allocations: { orderBy: { category: "asc" } },
      runs: { orderBy: { createdAt: "desc" }, take: 50 },
    },
  });
  if (!plan || plan.userId !== userId) throw new OpError("Autopilot plan not found", 404);
  return plan;
}

/** Inspect the most recent plan without authorizing work. */
export async function getAutopilotStatus(userId: string, id?: string) {
  if (id) return getAutopilotPlan(userId, id);
  return listAutopilotPlans(userId, 10);
}

/* ------------------------------- Approve ------------------------------- */

// One verified Admetos admin opens a fresh window. Outstanding reservations
// remain charged against the old window until every receipt is resolved.
export async function approveAutopilotPlan(
  userId: string,
  id: string,
  approvedBy: { id: string; label: string },
) {
  const plan = await prisma.autopilotPlan.findUnique({ where: { id } });
  if (!plan || plan.userId !== userId) throw new OpError("Autopilot plan not found", 404);
  if (!APPROVABLE_FROM.has(plan.status))
    throw new OpError(`Plan is already ${plan.status} - nothing to approve`, 400);

  const now = new Date();
  const windowEnd = new Date(now.getTime() + cadenceMs(plan.cadence));

  return prisma.$transaction(async (tx) => {
    await authorizeWork(tx, { userId, actor: "human:" + approvedBy.id }, true);
    const [fresh] = await tx.$queryRaw<{ status: AutopilotStatus }[]>`
      SELECT status::text FROM autopilot_plans WHERE id=${id} AND "userId"=${userId} FOR UPDATE`;
    if (!fresh || !APPROVABLE_FROM.has(fresh.status))
      throw new OpError("This plan changed. Review it again.", 409);
    if (await tx.autopilotAllocation.findFirst({ where: { planId: id, held: { gt: 0 } } }))
      throw new OpError("Reconcile pending charges before opening a new plan window.", 409);
    await tx.autopilotAllocation.updateMany({ where: { planId: id }, data: { spent: 0 } });
    return tx.autopilotPlan.update({
      where: { id, userId },
      data: {
        status: "active",
        approvedAt: now,
        approvedById: approvedBy.id,
        pausedReason: null,
        windowStart: now,
        windowEnd,
        nextRunAt: now,
      },
      include: { allocations: true },
    });
  });
}

/* -------------------------------- Pause -------------------------------- */

/** Pause an active plan. Callable by a human (REST/UI) OR an agent (MCP
 *  pause_autopilot) - unlike approve, pausing is not a privileged action; any
 *  actor who can see the plan can stop it from spending further. */
export async function pauseAutopilotPlan(
  userId: string,
  id: string,
  opts: { reason?: string; actor?: ActivityActor | null } = {},
) {
  const plan = await prisma.autopilotPlan.findUnique({ where: { id } });
  if (!plan || plan.userId !== userId) throw new OpError("Autopilot plan not found", 404);
  if (!PAUSABLE_FROM.has(plan.status))
    throw new OpError(`Plan is ${plan.status}, not running - nothing to pause`, 400);

  const who = opts.actor?.label ?? "you";
  return prisma.autopilotPlan.update({
    where: { id },
    data: {
      status: "paused",
      pausedReason: opts.reason?.trim() || `Paused by ${who}.`,
    },
    include: { allocations: true },
  });
}

/* ---------------------------- Budget guard ------------------------------ */
//
// Availability includes in-flight reservations. The wallet atomically
// reserves a plan allocation before a provider can start.
export interface AllocationRemaining {
  allocated: number;
  spent: number;
  remaining: number;
}

/** A non-committing peek at a category's remaining room. Used as a pre-flight
 *  check before attempting real paid work, so an exhausted category never
 *  even reaches the provider. */
export async function autopilotAllocationRemaining(
  planId: string,
  category: Category,
): Promise<AllocationRemaining | null> {
  const row = await prisma.autopilotAllocation.findFirst({ where: { planId, category } });
  if (!row) return null;
  return {
    allocated: row.allocated,
    spent: row.spent,
    remaining: Math.max(0, row.allocated - row.spent - row.held),
  };
}

/**
 * Atomically charge `amount` credits against a plan's category allocation.
 * Single conditional SQL UPDATE (spent = spent + amount WHERE spent + amount
 * <= allocated), the same atomicity pattern spendCredits uses for the credit
 * meter's decrement: the WHERE clause is evaluated against the row's current
 * committed value under the row lock the UPDATE takes, so two concurrent
 * charges against the same allocation can never both succeed past the cap -
 * Postgres serializes them. Returns ok:false (0 rows touched) when the charge
 * would exceed the ceiling; the caller never gets a partial/negative charge.
 */
export async function chargeAutopilotCategory(
  planId: string,
  category: Category,
  amount: number,
): Promise<{ ok: boolean }> {
  if (amount <= 0) return { ok: true };
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    UPDATE autopilot_allocations
    SET spent = spent + ${amount}, "updatedAt" = now()
    WHERE "planId" = ${planId}
      AND category = ${category}::"AutopilotCategory"
      AND allocated - spent - held >= ${amount}
    RETURNING id
  `);
  return { ok: rows.length > 0 };
}

/** Hard-stop the plan: "exhausted" when the whole approved budget for this
 *  window is now spent, "paused" when only the triggering category is at cap
 *  (other categories may still have room this window). Guarded to only
 *  transition FROM active, so it never clobbers a plan a human already
 *  paused/completed out from under them (idempotent no-op otherwise). */
async function hardStopPlan(
  planId: string,
  triggeredCategory: Category,
  userId: string,
  windowStart?: Date | null,
): Promise<void> {
  const allocations = await prisma.autopilotAllocation.findMany({ where: { planId } });
  if (allocations.length === 0) return;
  const totalAllocated = allocations.reduce((s, a) => s + a.allocated, 0);
  const totalSpent = allocations.reduce((s, a) => s + a.spent, 0);
  const allExhausted = allocations.every((a) => a.spent >= a.allocated);

  const trigger = allocations.find((a) => a.category === triggeredCategory);
  if (trigger?.held) return;
  const status: AutopilotStatus = allExhausted || totalSpent >= totalAllocated ? "exhausted" : "paused";
  const reason =
    status === "exhausted"
      ? `Full budget spent for this window (${totalSpent}/${totalAllocated} credits).`
      : `${triggeredCategory} allocation exhausted (${trigger?.spent ?? 0}/${trigger?.allocated ?? 0} credits). ` +
        `Other categories may still have room. Re-approve to open a fresh window.`;

  await prisma.autopilotPlan.updateMany({
    where: { id: planId, userId, windowStart, status: "active" },
    data: { status, pausedReason: reason },
  });
}

/** Append an audit row so the human can see exactly what the autopilot did. */
export async function recordAutopilotRun(input: {
  planId: string;
  userId: string;
  category: Category;
  action: string;
  creditsSpent: number;
  ref?: string | null;
  summary?: string | null;
}) {
  return prisma.autopilotRun.create({
    data: {
      planId: input.planId,
      userId: input.userId,
      category: input.category,
      action: input.action,
      creditsSpent: Math.max(0, input.creditsSpent),
      ref: input.ref ?? null,
      summary: input.summary ?? null,
    },
  });
}

export type StepResult<T> = { ran: true; result: T; creditsSpent: number } | { ran: false; reason: string };

// Observe confirmed receipts for this step, including when its caller fails
// after a successful charge. Concurrent balance changes are irrelevant.
export async function runAutopilotStep<T>(opts: {
  userId: string;
  planId: string;
  category: Category;
  action: string;
  cost: number;
  windowStart?: Date | null;
  ref?: string;
  run: () => Promise<T>;
  summaryFor: (result: T) => string;
}): Promise<StepResult<T>> {
  const { userId, planId, category, action, cost, ref, run, summaryFor } = opts;

  if (cost > 0) {
    const remaining = await autopilotAllocationRemaining(planId, category);
    if (!remaining || remaining.remaining < cost) {
      await hardStopPlan(planId, category, userId, opts.windowStart);
      return { ran: false, reason: `${category} budget exhausted` };
    }
  }

  let spent = 0;
  let result: T;
  try {
    result = await measureSpend(
      userId,
      cost,
      run,
      (n) => {
        spent = n;
      },
      { planId, category, windowStart: opts.windowStart },
    );
  } catch (error) {
    if (spent)
      await recordAutopilotRun({
        planId,
        userId,
        category,
        action,
        creditsSpent: spent,
        ref,
        summary: "Work stopped after a confirmed charge. Check the result before retrying.",
      });
    if (error instanceof OpError) return { ran: false, reason: error.message };
    throw error;
  }

  await recordAutopilotRun({
    planId,
    userId,
    category,
    action,
    creditsSpent: spent,
    ref,
    summary: summaryFor(result),
  });

  return { ran: true, result, creditsSpent: spent };
}

// Claim and advance under the same row lock. A restarted scheduler cannot
// issue the same tick again. Keep the spent bar visible until the next window.
export async function claimAutopilotTick(userId: string, id: string, now: Date) {
  const plan = await prisma.autopilotPlan.findFirst({
    where: { id, userId, status: "active", nextRunAt: { lte: now } },
  });
  if (!plan) return null;
  return prisma.$transaction(async (tx) => {
    if (!plan.approvedById || !plan.approvedAt) throw new OpError("This plan needs admin approval.", 403);
    await authorizeWork(tx, { userId, actor: "human:" + plan.approvedById }, true);
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM autopilot_plans WHERE id=${id} AND "userId"=${userId} AND status='active'
        AND "approvedAt"=${plan.approvedAt} AND "approvedById"=${plan.approvedById}
        AND "nextRunAt"<=${now} FOR UPDATE`;
    if (!locked) return null;
    if (await tx.autopilotAllocation.findFirst({ where: { planId: id, held: { gt: 0 } } })) return null;
    const nextRunAt = new Date(now.getTime() + cadenceMs(plan.cadence));
    const renew = !plan.windowStart || !plan.windowEnd || +plan.windowEnd <= +now;
    if (renew) await tx.autopilotAllocation.updateMany({ where: { planId: id }, data: { spent: 0 } });
    return tx.autopilotPlan.update({
      where: { id },
      data: {
        lastRunAt: now,
        nextRunAt,
        ...(renew ? { windowStart: now, windowEnd: nextRunAt } : {}),
      },
      include: { allocations: true },
    });
  });
}

export { cadenceMs };
export type { AutopilotCategory, AutopilotStatus };
