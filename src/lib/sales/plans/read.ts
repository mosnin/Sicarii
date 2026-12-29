import { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { readSnapshot } from "../snapshot";
import { databaseNow } from "../work-dispatch";
import { checked, issuer, planOrg, type Caller, type Tx } from "./control";
import { bounds, list } from "./spec";

type Totals = { id: string; spent: number; held: number; calls: number; unresolved: number };
async function amounts(tx: Tx, userId: string, orgId: string, ids: string[]) {
  if (!ids.length) return new Map<string, Totals>();
  // One indexed aggregation, independent of the number of runs on screen.
  // The complete schedule fits in int32 under the plan and per-call bounds.
  const totals = await tx.$queryRaw<Totals[]>`
    SELECT r."planId" AS id,count(*)::int AS calls,
      coalesce(sum(q."costMicros") FILTER (WHERE q.state='settled'),0)::int AS spent,
      coalesce(sum(q."ceilingMicros") FILTER (WHERE q.state IN ('running','reserved','uncertain')),0)::int AS held,
      count(*) FILTER (WHERE q.state IN ('running','reserved','uncertain'))::int AS unresolved
    FROM scalar_research_runs r
    JOIN scalar_research_steps s ON s."runId"=r.id
    JOIN scalar_research_requests q ON q.id=s."requestId"
    WHERE q."userId"=${userId} AND q."orgId"=${orgId} AND r."planId" IN (${Prisma.join(ids)})
    GROUP BY r."planId"`;
  return new Map(totals.map((row) => [row.id, row]));
}
const byDate = [{ createdAt: "desc" }, { id: "desc" }] as const;

export async function readPlans(c: Caller, raw: unknown) {
  const parsed = list.safeParse(raw);
  if (!parsed.success) throw new OpError("Check the plan filters, run and page.");
  const q = parsed.data;
  if ((q.run && !q.id) || (q.id && (q.before || q.take || q.status)))
    throw new OpError("Read one plan or list a page.");
  return readSnapshot(async (tx) => {
    const orgId = await planOrg(tx, c, true),
      userId = c.userId;
    const admin =
      c.actor.startsWith("human:") &&
      !!(await tx.teamMember.findFirst({
        where: { workspaceId: userId, userId: c.actor.slice(6), role: "admin" },
        select: { id: true },
      }));
    const where = { userId, orgId, issuer: issuer() };
    const before = q.before
      ? await tx.salesResearchPlan.findFirst({
          where: { ...where, id: q.before },
          select: { createdAt: true, id: true },
        })
      : null;
    if (q.before && !before) throw new OpError("The previous page is unavailable.");
    const take = q.id ? 1 : (q.take ?? 8);
    const rows = await tx.salesResearchPlan.findMany({
      where: {
        ...where,
        status: q.status,
        id: q.id,
        ...(before
          ? {
              OR: [
                { createdAt: { lt: before.createdAt } },
                { createdAt: before.createdAt, id: { lt: before.id } },
              ],
            }
          : {}),
      },
      orderBy: [...byDate],
      take: take + 1,
      include: {
        salesSetup: {select:{id:true,revision:true}},
        runs: {
          where: { ordinal: q.run },
          orderBy: { ordinal: "desc" },
          take: 1,
          select: {
            id: true,
            ordinal: true,
            reason: true,
            startedAt: true,
            finishedAt: true,
            leaseUntil: true,
            matched: true,
            companies: true,
            reviews: true,
            _count: { select: { steps: true } },
          },
        },
      },
    });
    if (q.id && (!rows.length || (q.run && !rows[0].runs.length)))
      throw new OpError("Research plan or run unavailable.", 404);
    const page = rows.slice(0, take);
    const totals = await amounts(
      tx,
      userId,
      orgId,
      page.map((r) => r.id),
    );
    const now = await databaseNow(tx);
    const run = q.id ? page[0].runs[0] : null;
    const proof =
      run && admin
        ? await tx.salesResearchStep.findMany({
            where: { runId: run.id, request: { userId, orgId } },
            orderBy: [{ request: { createdAt: "asc" } }, { slot: "asc" }],
            take: 71,
            select: {
              slot: true,
              taskId: true,
              request: {
                select: {
                  id: true,
                  operation: true,
                  state: true,
                  ceilingMicros: true,
                  costMicros: true,
                  purgeAt: true,
                  reason: true,
                },
              },
            },
          })
        : null;
    const items = page.map((p) => {
      const spec = checked(p),
        limits = bounds(spec);
      const r = p.runs[0],
        u = totals.get(p.id);
      return {
        id: p.id,
        name: spec.name,
        status: p.status,
        reason: p.reason,
        revision: p.revision,
        projectId: p.projectId,
        completed: p.completed,
        runs: spec.runs,
        nextRunAt: p.status === "active" ? p.nextRunAt : null,
        expiresAt: p.expiresAt,
        lifetimeMicros: limits.lifetimeMicros,
        spentMicros: u?.spent ?? 0,
        heldMicros: u?.held ?? 0,
        unresolved: u?.unresolved ?? 0,
        calls: u?.calls ?? 0,
        ...(q.id
          ? {
              spec,
              ...(p.salesSetup ? {setup:p.salesSetup} : {}),
              steps: limits.steps,
              maxMicros: limits.maxMicros,
              approvedAt: p.approvedAt,
              ...(admin ? { specHash: p.specHash } : {}),
            }
          : {}),
        run: r
          ? {
              ordinal: r.ordinal,
              startedAt: r.startedAt,
              finishedAt: r.finishedAt,
              reason: r.reason,
              executing: !!r.leaseUntil && r.leaseUntil > now,
              steps: r._count.steps,
              companies: r.companies,
              people: r.matched,
              reviews: r.reviews,
              ...(proof
                ? {
                    receipts: proof.map(({ slot, taskId, request }) => ({
                      slot,
                      taskId,
                      id: request.id,
                      operation: request.operation,
                      state: request.state,
                      costMicros: request.costMicros,
                      ceilingMicros: request.ceilingMicros,
                      reason: request.reason,
                      reviewUntil: request.purgeAt && request.purgeAt > now ? request.purgeAt : null,
                    })),
                  }
                : {}),
            }
          : null,
      };
    });
    return {
      items,
      next: rows.length > take ? page.at(-1)!.id : null,
      ...(c.actor.startsWith("human:") ? { admin } : {}),
    };
  });
}
