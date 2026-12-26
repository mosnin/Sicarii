import { randomUUID } from "node:crypto";
import type { Prisma, SalesResearchPlan } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { isResearchConfigured } from "@/lib/research-operations";
import { cacheEnabled } from "../research-execution";
import { workAccess } from "../authority";
import { authorizedOrg, fingerprint, hash } from "../research-ledger";
import { databaseNow } from "../work-dispatch";
import { audience } from "../live";
import { approval, selection, bounds, interval, day, proposal, validate } from "./spec";

export type Tx = Prisma.TransactionClient;
export type Caller = { userId: string; actor: string };
export const issuer = () => process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "") ?? "";
export function checked(plan: SalesResearchPlan) {
  const q = validate(plan.spec);
  if (plan.specHash !== fingerprint(q)) throw new OpError("The terms changed. Submit a new proposal.", 409);
  return q;
}
export async function lock(tx: Tx, id: string, userId: string) {
  // Match withdrawal lock order so a pending decision cannot overtake a revocation.
  await tx.$executeRaw`SELECT 1 FROM admetos_workspaces WHERE "workspaceId"=${userId} FOR SHARE`;
  const [p] = await tx.$queryRaw<SalesResearchPlan[]>`
    SELECT * FROM scalar_research_plans WHERE id=${id} AND "userId"=${userId} FOR UPDATE`;
  if (!p) throw new OpError("Research plan unavailable.", 404);
  return p;
}

export async function changed(tx: Tx, userId: string) {
  if (process.env.SCALAR_LIVE_POSTGRES_URL)
    await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(userId)})`;
}
export async function audit(tx: Tx, p: SalesResearchPlan, actorId: string, action: string) {
  await tx.salesResearchDecision.create({
    data: {
      userId: p.userId,
      actorId,
      action: "plan_" + action,
      operation: p.id,
      revision: p.revision,
      changes: { specHash: p.specHash, status: p.status, completed: p.completed, reason: p.reason },
    },
  });
  await changed(tx, p.userId);
}
const status = (p: SalesResearchPlan) => ({
  id: p.id,
  status: p.status,
  revision: p.revision,
  projectId: p.projectId,
});

// Proposing or stopping a plan confers no authority to spend. Internal
// assistants may do so for members under the same rules as the workspace.
export async function planOrg(tx: Tx, c: Caller, read = false) {
  const { binding } = await workAccess(tx, c, read ? { tool: "sales_research_plans" } : {});
  if (!binding || !issuer() || binding.issuer !== issuer())
    throw new OpError("Original Admetos workspace unavailable.", 403);
  return binding.orgId;
}
export async function propose(c: Caller, input: unknown) {
  const parsed = proposal.safeParse(input);
  if (!parsed.success) throw new OpError("Check the plan, target, schedule and stable proposal key.");
  const { key, ...terms } = parsed.data;
  const spec = validate(terms);
  const specHash = fingerprint(spec),
    keyHash = hash(key),
    userId = c.userId;
  return prisma.$transaction(async (tx) => {
    const orgId = await planOrg(tx, c);
    const id = randomUUID();
    const p = await tx.salesResearchPlan.upsert({
      where: { userId_keyHash: { userId, keyHash } },
      create: { id, userId, orgId, issuer: issuer(), spec, keyHash, specHash },
      update: { keyHash },
    });
    if (p.specHash !== specHash || p.orgId !== orgId || p.issuer !== issuer())
      throw new OpError("Proposal key already in use. Use the same terms or choose another key.", 409);
    if (p.id === id) await audit(tx, p, c.actor, "proposed");
    return { ...status(p), ...bounds(spec), replayed: p.id !== id };
  });
}

export async function decide(c: Caller, action: "approve" | "pause" | "close", input: unknown) {
  const parsed = (action === "approve" ? approval : selection).safeParse(input);
  if (!parsed.success) throw new OpError("Review the current plan and its spending limits.");
  const terms = parsed.data;
  const { userId } = c;
  return prisma.$transaction(async (tx) => {
    const p = await lock(tx, terms.id, userId);
    const orgId = action === "pause" ? await planOrg(tx, c) : await authorizedOrg(tx, c, true);
    if (p.issuer !== issuer() || p.orgId !== orgId) throw new OpError("Plan organization changed.", 403);
    if (p.revision !== terms.revision) throw new OpError("Plan changed. Refresh before continuing.", 409);
    const now = await databaseNow(tx);
    let update: Prisma.SalesResearchPlanUncheckedUpdateInput;
    if (action === "approve") {
      if (!["draft", "paused"].includes(p.status))
        throw new OpError("Only a draft or paused plan can be approved.", 409);
      const spec = checked(p);
      const limits = bounds(spec);
      if (
        !("specHash" in terms) ||
        !("confirmMicros" in terms) ||
        p.specHash !== terms.specHash ||
        terms.confirmMicros !== limits.lifetimeMicros
      )
        throw new OpError("Confirm the full original plan ceiling.", 409);
      if (!cacheEnabled() || !isResearchConfigured())
        throw new OpError("Connect Research and its review store before activation.", 503);
      const policy = await tx.salesResearchPolicy.findUnique({ where: { userId } });
      if (
        !policy ||
        policy.maxCallMicros < spec.maxCallMicros ||
        policy.agentDailyMicros < spec.maxCallMicros ||
        (policy.dailyMicros !== null && policy.dailyMicros < spec.maxCallMicros)
      )
        throw new OpError("Check the workspace, agent and per-call limits in Sales desk, Research.", 409);
      const settings = await tx.outreachSettings.findUnique({
        where: { userId },
        select: { agentAccessEnabled: true, agentMayBuy: true },
      });
      if (settings && (!settings.agentAccessEnabled || !settings.agentMayBuy))
        throw new OpError("Agent access and purchases must be enabled for a recurring plan.", 403);
      if (
        spec.domain &&
        (await tx.suppression.findFirst({
          where: { userId, kind: "DOMAIN", value: spec.domain, undoneAt: null },
          select: { id: true },
        }))
      )
        throw new OpError("A suppressed domain cannot be researched.", 409);
      const expiresAt = p.expiresAt ?? new Date(+now + (spec.runs - 1) * interval(spec) + day);
      if (now >= expiresAt || p.completed >= spec.runs)
        throw new OpError("Approval has expired. Propose a new plan.", 409);
      if (p.approvedAt && !p.projectId) throw new OpError("Original project unavailable.", 409);
      if (p.projectId) {
        const project = await tx.salesProject.findFirst({
          where: { id: p.projectId, userId, paused: false },
          select: { id: true },
        });
        if (!project) throw new OpError("Resume the original project before the plan.", 409);
      }
      const run = await tx.salesResearchRun.findUnique({
        where: { planId_ordinal: { planId: p.id, ordinal: p.completed + 1 } },
        select: {
          id: true,
          steps: { select: { request: { select: { state: true, reason: true, purgeAt: true } } } },
        },
      });
      if (
        run?.steps.some(
          ({ request: r }) =>
            r.state !== "settled" || !r.purgeAt || r.purgeAt <= now || r.reason === "operator_reconciled",
        )
      )
        throw new OpError(
          "A receipt needs review or has expired. Reconcile spending and close the plan before starting over.",
          409,
        );
      const projectId =
        p.projectId ??
        (
          await tx.salesProject.create({
            data: {
              userId,
              name: "Research / " + spec.name,
              requestKey: "research:" + randomUUID(),
              slots: 3,
              initialSlots: 3,
            },
            select: { id: true },
          })
        ).id;
      update = {
        projectId,
        approvedBy: c.actor.slice("human:".length),
        approvedAt: now,
        expiresAt,
        status: "active",
        reason: null,
        nextRunAt: p.nextRunAt && !run && p.nextRunAt > now ? p.nextRunAt : now,
      };
    } else {
      if (action === "pause" && p.status !== "active")
        throw new OpError("Only an active plan can be paused.", 409);
      if (action === "close" && !["draft", "paused"].includes(p.status))
        throw new OpError("Pause the plan before closing it.", 409);
      await tx.salesResearchRun.updateMany({
        where: { planId: p.id, finishedAt: null },
        data: { lease: null, leaseUntil: null },
      });
      update =
        action === "pause"
          ? { status: "paused", reason: "requested" }
          : { status: "closed", nextRunAt: null, reason: "closed" };
    }
    const result = await tx.salesResearchPlan.update({
      where: { id: p.id },
      data: { ...update, revision: { increment: 1 } },
    });
    await audit(tx, result, c.actor, action);
    return status(result);
  });
}
