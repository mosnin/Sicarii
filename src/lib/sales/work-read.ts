import { z } from "zod";
import { readSnapshot } from "./snapshot";
import { OpError } from "@/lib/op-error";
import type { Prisma } from "@/generated/prisma/client";
import { workAccess } from "./authority";
import { brief, compact, databaseNow, expiredReason } from "./work-dispatch";
import { kinds } from "./work-intake";
import { planWork } from "./topology";
import type { Caller } from "./work";

const id = z.string().uuid();
export const fields = {
  id: true,
  name: true,
  slots: true,
  paused: true,
  updatedAt: true,
  revision: true,
} as const;
const actionOrder = ["ready", "held", "leased", "waiting", "done"] as const;
const actionCursor = /^a1\.([0-4])\.(\d{1,10})\.([\da-f-]{36})$/i;
export const query = z.object({
  projectId: id.optional(),
  cursor: z.union([id, z.string().regex(actionCursor)]).optional(),
  order: z.enum(["action", "stable"]).optional(),
  state: z.enum(["ready", "leased", "done", "held", "waiting"]).optional(),
  kind: z.enum(kinds).optional(),
  owner: z.literal("me").optional(),
  q: z.string().trim().min(1).max(80).optional(),
});
export const plan = z.object({ projectId: id });
export const inspect = z.object({
  projectId: id,
  taskId: id,
  before: z.coerce.number().int().nonnegative().optional(),
});
type Tx = Prisma.TransactionClient;
type OpenRow = { state: string; leaseUntil: Date | null };

function visible<T extends OpenRow>(t: T, now: Date) {
  return t.state === "leased" && t.leaseUntil && t.leaseUntil <= now
    ? { ...t, state: "held", leaseUntil: null, result: expiredReason }
    : t;
}

async function findProject(tx: Tx, c: Caller, projectId: string) {
  const project = await tx.salesProject.findFirst({
    where: { id: projectId, userId: c.userId },
    select: fields,
  });
  if (!project) throw new OpError("Project not found.", 404);
  return project;
}

function snapshot<T>(
  c: Caller,
  tool: "sales_work" | "sales_task" | "sales_plan",
  projectId: string | undefined,
  fn: (tx: Tx, restricted: string | null) => Promise<T>,
) {
  return readSnapshot(async (tx) => {
    const { key } = await workAccess(tx, c, { tool, projectId });
    return fn(tx, key?.projectId ?? null);
  });
}

const pageFields = {
  ...compact,
  owner: true,
  ordinal: true,
  _count: { select: { prerequisites: { where: { required: { state: { not: "done" } } } } } },
} as const;
type PageTask = Prisma.SalesTaskGetPayload<{ select: typeof pageFields }>;
function position(cursor: string | undefined, action: boolean) {
  if (!cursor) return;
  if (action) {
    const m = actionCursor.exec(cursor);
    if (m && Number(m[2]) <= 2147483647 && id.safeParse(m[3]).success)
      return { rank: Number(m[1]), ordinal: Number(m[2]), id: m[3] };
  } else if (id.safeParse(cursor).success) return;
  throw new OpError("Invalid page for this order. Return to the first page.", 400);
}
export function readWork(
  c: Caller,
  { projectId, cursor, state, kind, owner, q, order }: z.infer<typeof query>,
) {
  const action = order === "action" && !!projectId;
  const marker = position(cursor, action);
  if (marker && state && state !== actionOrder[marker.rank])
    throw new OpError("Start a new page for this filter.", 400);
  return snapshot(c, "sales_work", projectId, async (tx, restricted) => {
    if (!projectId) {
      const projects = await tx.salesProject.findMany({
        where: {
          userId: c.userId,
          ...(restricted ? { AND: { id: restricted } } : {}),
          ...(q ? { name: { contains: q, mode: "insensitive" as const } } : {}),
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        orderBy: { id: "asc" },
        take: 31,
        select: { ...fields, _count: { select: { tasks: true } } },
      });
      return { projects: projects.slice(0, 30), next: projects.length > 30 ? projects[29].id : null };
    }
    const project = await findProject(tx, c, projectId);
    const now = await databaseNow(tx);
    const expired = { state: "leased", leaseUntil: { lte: now } };
    const filter = (status?: string): Prisma.SalesTaskWhereInput =>
      status === "held"
        ? { OR: [{ state: status }, expired] }
        : status === "leased"
          ? { state: status, leaseUntil: { gt: now } }
          : status
            ? { state: status }
            : {};
    const scope = {
      projectId,
      ...(q ? { title: { contains: q, mode: "insensitive" as const } } : {}),
      ...(kind ? { kind } : {}),
      ...(owner ? { owner: c.actor } : {}),
    };
    const counts = await tx.salesTask.groupBy({ by: ["state"], where: scope, _count: { _all: true } });
    const overdue = await tx.salesTask.count({ where: { ...scope, ...expired } });
    const totals = Object.fromEntries(counts.map((x) => [x.state, x._count._all]));
    if (overdue) {
      totals.leased -= overdue;
      totals.held = (totals.held ?? 0) + overdue;
    }
    const rows: PageTask[] = [];
    if (action) {
      // Use the same snapshot as the counts. Probe only populated buckets
      // and stop after the lookahead row. Live state changes can move an
      // item between pages, so keep ID ordering as the agent scan default.
      for (let i = marker?.rank ?? 0; i < actionOrder.length && rows.length < 31; i++) {
        const status = actionOrder[i];
        if ((state && status !== state) || !totals[status]) continue;
        const next =
          marker && marker.rank === i
            ? {
                OR: [{ ordinal: { gt: marker.ordinal } }, { ordinal: marker.ordinal, id: { gt: marker.id } }],
              }
            : {};
        rows.push(
          ...(await tx.salesTask.findMany({
            where: { ...scope, AND: [filter(status), next] },
            orderBy: [{ ordinal: "asc" }, { id: "asc" }],
            select: pageFields,
            take: 31 - rows.length,
          })),
        );
      }
    } else {
      rows.push(
        ...(await tx.salesTask.findMany({
          where: { ...scope, ...filter(state), ...(cursor ? { id: { gt: cursor } } : {}) },
          orderBy: { id: "asc" },
          select: pageFields,
          take: 31,
        })),
      );
    }
    const last = rows.length > 30 ? visible(rows[29], now) : null;
    return {
      project,
      active:
        kind || q || owner
          ? await tx.salesTask.count({ where: { projectId, state: "leased", leaseUntil: { gt: now } } })
          : (totals.leased ?? 0),
      counts: totals,
      tasks: rows.slice(0, 30).map(({ owner, _count, ...t }) => {
        const { ordinal, ...v } = visible(t, now);
        return {
          ...brief(v),
          ...(action && ordinal ? { number: ordinal } : {}),
          mine: v.state === t.state && owner === c.actor,
          ...(_count.prerequisites ? { waitingFor: _count.prerequisites } : {}),
        };
      }),
      next: last
        ? action
          ? ["a1", actionOrder.findIndex((s) => s === last.state), last.ordinal, last.id].join(".")
          : last.id
        : null,
    };
  });
}

const linked = {
  id: true,
  requestKey: true,
  title: true,
  kind: true,
  state: true,
  leaseUntil: true,
} as const;
export function detail(c: Caller, { projectId, taskId, before }: z.infer<typeof inspect>) {
  return snapshot(c, "sales_task", projectId, async (tx) => {
    await findProject(tx, c, projectId);
    const now = await databaseNow(tx);
    const t = await tx.salesTask.findFirst({
      where: { projectId, id: taskId },
      select: {
        ...compact,
        owner: true,
        ordinal: true,
        createdAt: true,
        updatedAt: true,
        prerequisites: {
          select: { required: { select: { ...linked, result: true } } },
          orderBy: { requiredId: "asc" },
          take: 16,
        },
        dependents: { select: { task: { select: linked } }, orderBy: { taskId: "asc" }, take: 12 },
        _count: { select: { dependents: true } },
        receipts: {
          where: before === undefined ? {} : { revision: { lt: before } },
          orderBy: { revision: "desc" },
          take: 21,
          select: { revision: true, createdAt: true, state: true, actor: true, action: true, evidence: true },
        },
      },
    });
    if (!t) throw new OpError("Task not found.", 404);
    const { owner, ordinal, prerequisites, dependents, receipts, _count, ...task } = t;
    const view = visible(task, now);
    const proof =
      t.check != null
        ? await tx.salesResearchRequest.findFirst({
            where: { workTaskId: t.id, userId: c.userId },
            orderBy: { workRevision: "desc" },
            select: { workRevision: true, state: true, id: true, purgeAt: true, costMicros: true },
          })
        : null;
    const schedule =
      task.kind === "review"
        ? await tx.salesResearchStep.findFirst({
            where: {
              taskId: task.id,
              run: { plan: { userId: c.userId, projectId } },
              request: { userId: c.userId },
            },
            select: {
              run: { select: { planId: true, ordinal: true } },
              request: { select: { id: true, purgeAt: true } },
            },
          })
        : null;
    const reviewer =
      (proof || schedule) &&
      c.actor.startsWith("human:") &&
      (await tx.teamMember.findFirst({
        where: { workspaceId: c.userId, userId: c.actor.slice(6), role: "admin" },
        select: { id: true },
      }));
    const current = proof && reviewer && proof.purgeAt && proof.purgeAt > now;
    const held =
      current && task.state === "held"
        ? await tx.salesReceipt.findUnique({
            where: { taskId_revision: { taskId: task.id, revision: task.revision } },
            select: { action: true },
          })
        : null;
    return {
      ...(schedule
        ? {
            schedule: {
              run: schedule.run.ordinal,
              ...(reviewer
                ? {
                    planId: schedule.run.planId,
                    requestId: schedule.request.id,
                    reviewUntil:
                      schedule.request.purgeAt && schedule.request.purgeAt > now
                        ? schedule.request.purgeAt
                        : null,
                  }
                : {}),
            },
          }
        : {}),
      ...(proof
        ? {
            research: {
              revision: proof.workRevision,
              state: proof.state,
              ...(reviewer
                ? {
                    operationId: proof.id,
                    costMicros: proof.costMicros,
                    reviewUntil: current ? proof.purgeAt : null,
                    mayApply: !!held && held.action !== "run_research" && proof.state === "settled",
                  }
                : {}),
            },
          }
        : {}),
      task: {
        ...brief(view),
        ...(ordinal ? { number: ordinal } : {}),
        mine: view.state === task.state && owner === c.actor,
      },
      prerequisites: prerequisites.map((p) => visible(p.required, now)),
      dependents: dependents.map((d) => visible(d.task, now)),
      dependentCount: _count.dependents,
      history: receipts.slice(0, 20).map(({ actor, ...r }) => ({
        ...r,
        by:
          actor === c.actor
            ? "you"
            : actor.startsWith("system:")
              ? actor
              : actor.startsWith("human:")
                ? "person"
                : "agent",
      })),
      before: receipts.length > 20 ? receipts[19].revision : null,
    };
  });
}

export async function capacity(c: Caller, { projectId }: z.infer<typeof plan>) {
  // Read edges and remaining jobs in the same snapshot, then release the
  // connection before running the CPU-bound scheduling analysis.
  const { project, tasks, edges, now } = await snapshot(c, "sales_plan", projectId, async (tx) => {
    const project = await findProject(tx, c, projectId);
    const now = await databaseNow(tx);
    const tasks = await tx.salesTask.findMany({
      where: { projectId, state: { not: "done" } },
      orderBy: [{ ordinal: "asc" }, { id: "asc" }],
      take: 10001,
      select: { id: true, state: true, leaseUntil: true, estimateSeconds: true, dueAt: true },
    });
    if (tasks.length > 10000)
      throw new OpError("Plan up to 10,000 open tasks. Split the next phase into a separate project.", 422);
    const edges = await tx.salesTaskDependency.findMany({
      where: { projectId, task: { state: { not: "done" } }, required: { state: { not: "done" } } },
      select: { taskId: true, requiredId: true },
      take: 160001,
    });
    if (edges.length > 160000) throw new OpError("Too many dependencies to plan.", 422);
    return { project, tasks, edges, now };
  });
  const parents = new Map(tasks.map((t) => [t.id, [] as string[]]));
  for (const e of edges) parents.get(e.taskId)!.push(e.requiredId);
  const summary = planWork(
    tasks.map((t) => ({ ...visible(t, now), parents: parents.get(t.id)! })),
    project.slots,
    now,
  );
  return { asOf: now, paused: project.paused, slots: project.slots, revision: project.revision, ...summary };
}

export async function humanPlan(c: Caller, input: z.infer<typeof plan>) {
  const result = await capacity(c, input);
  const records = await snapshot(c, "sales_plan", input.projectId, async (tx) => {
    const current = await findProject(tx, c, input.projectId);
    if (current.revision !== result.revision)
      throw new OpError("The project changed. Refresh the plan.", 409);
    return tx.salesTask.findMany({
      where: { projectId: input.projectId, project: { userId: c.userId }, id: { in: result.path } },
      select: { id: true, title: true, kind: true, estimateSeconds: true },
    });
  });
  const byId = new Map(records.map((r) => [r.id, r]));
  return { ...result, steps: result.path.flatMap((id) => byId.get(id) ?? []) };
}
