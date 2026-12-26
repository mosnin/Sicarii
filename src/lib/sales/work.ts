import { authorizeWork } from "./authority";
import { audience } from "./live";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import type { Prisma, SalesTask } from "@/generated/prisma/client";

const id = z.string().uuid();
const key = z.string().trim().min(1).max(100);
export const kinds = ["research", "qualify", "draft", "review", "follow_up"] as const;
const entry = z.object({ key, title: z.string().trim().min(1).max(240), kind: z.enum(kinds) });
export const create = z.object({
  key,
  name: z.string().trim().min(1).max(110),
  slots: z.number().int().min(1).max(64).default(3),
});
export const batch = z.object({ projectId: id, tasks: z.array(entry).min(1).max(100) });
export const claim = z.object({ projectId: id, count: z.number().int().min(1).max(20).default(1) });
export const finish = z.object({
  projectId: id,
  taskId: id,
  revision: z.number().int().positive(),
  state: z.enum(["done", "held"]),
  result: z.string().trim().min(1).max(600),
});
export const query = z.object({
  projectId: id.optional(),
  cursor: id.optional(),
  state: z.enum(["ready", "leased", "done", "held"]).optional(),
});
export const controls = z.object({
  projectId: id,
  paused: z.boolean(),
  slots: z.number().int().min(1).max(64),
});
export const release = z.object({ projectId: id, taskId: id, revision: z.number().int().min(1) });
export type Caller = { userId: string; actor: string };
type Tx = Prisma.TransactionClient;
const fields = { id: true, name: true, slots: true, paused: true, updatedAt: true } as const;
const compact = {
  id: true,
  title: true,
  kind: true,
  state: true,
  revision: true,
  leaseUntil: true,
  attempts: true,
  result: true,
} as const;

export async function createProject(c: Caller, input: z.infer<typeof create>) {
  const { key: requestKey, ...data } = input;
  const row = await prisma.$transaction(async (tx) => {
    await authorizeWork(tx, c);
    return tx.salesProject.upsert({
      where: { userId_requestKey: { userId: c.userId, requestKey } },
      create: { userId: c.userId, requestKey, ...data },
      update: { requestKey },
      select: fields,
    });
  });
  if (row.name !== input.name) throw new OpError("Project key already used.", 409);
  if (process.env.SCALAR_LIVE_POSTGRES_URL)
    await prisma.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(c.userId)})`.catch(() => {});
  return row;
}

// Do not occupy a database connection per worker waiting on the same project.
// This queue only manages local pressure. Postgres still arbitrates across replicas.
const waiting = new Map<string, { tail: Promise<void>; depth: number }>();
async function locked<T>(
  c: Caller,
  projectId: string,
  fn: (tx: Tx, p: { slots: number; paused: boolean }) => Promise<T>,
) {
  const key = JSON.stringify([c.userId, projectId]);
  const queue = waiting.get(key) ?? { tail: Promise.resolve(), depth: 0 };
  if (queue.depth >= 128) throw new OpError("Project busy. Back off before retrying.", 429);
  const ahead = queue.tail;
  let done!: () => void;
  queue.tail = new Promise<void>((resolve) => {
    done = resolve;
  });
  queue.depth++;
  waiting.set(key, queue);
  const deadline = Date.now() + 12000;
  try {
    await ahead;
    if (Date.now() > deadline) throw new OpError("Project busy. Back off before retrying.", 429);
    return await prisma.$transaction(
      async (tx) => {
        const [p] = await tx.$queryRaw<
          { slots: number; paused: boolean }[]
        >`SELECT slots, paused FROM scalar_sales_projects WHERE id=${projectId} AND "userId"=${c.userId} FOR UPDATE`;
        if (!p) throw new OpError("Project not found.", 404);
        await authorizeWork(tx, c);
        const output = await fn(tx, p);
        if (process.env.SCALAR_LIVE_POSTGRES_URL)
          await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(c.userId)})`;
        return output;
      },
      { maxWait: 5000, timeout: 10000 },
    );
  } finally {
    done();
    if (--queue.depth === 0) waiting.delete(key);
  }
}
export function addTasks(c: Caller, { projectId, tasks }: z.infer<typeof batch>) {
  return locked(c, projectId, async (tx) => {
    if (new Set(tasks.map((t) => t.key)).size !== tasks.length) throw new OpError("Duplicate task keys.");
    const existing = await tx.salesTask.findMany({
      where: { projectId, requestKey: { in: tasks.map((t) => t.key) } },
    });
    if (
      existing.some(
        (t) => !tasks.some((e) => e.key === t.requestKey && e.title === t.title && e.kind === t.kind),
      )
    )
      throw new OpError("A task key already belongs to different work.", 409);
    const rows = await tx.salesTask.createManyAndReturn({
      data: tasks.map(({ key, ...data }) => ({ projectId, requestKey: key, ...data })),
      skipDuplicates: true,
      select: { id: true },
    });
    if (rows.length)
      await tx.salesReceipt.createMany({
        data: rows.map((t) => ({ taskId: t.id, revision: 0, actor: c.actor, state: "ready" })),
      });
    return { added: rows.length, duplicates: tasks.length - rows.length };
  });
}

async function move(tx: Tx, c: Caller, t: SalesTask, state: string, patch: Prisma.SalesTaskUpdateInput) {
  const row = await tx.salesTask.update({
    where: { id: t.id, revision: t.revision },
    data: {
      ...patch,
      state,
      revision: { increment: 1 },
      receipts: { create: { revision: t.revision + 1, state, actor: c.actor } },
    },
    select: compact,
  });
  return row;
}

const expiredReason = "Lease expired. Reconcile effects before returning to the queue.";

export function claimTasks(c: Caller, { projectId, count }: z.infer<typeof claim>) {
  return locked(c, projectId, async (tx, p) => {
    if (p.paused) throw new OpError("Project paused.", 409);
    const now = new Date();
    // Never silently replay a paid or externally visible action after a lost lease.
    const expired = await tx.salesTask.findMany({
      where: { projectId, state: "leased", leaseUntil: { lte: now } },
      take: 64,
    });
    for (const t of expired)
      await move(tx, c, t, "held", {
        leaseUntil: null,
        result: expiredReason,
      });
    const active = await tx.salesTask.count({ where: { projectId, state: "leased" } });
    const room = Math.min(count, Math.max(0, p.slots - active));
    const rows = room
      ? await tx.salesTask.findMany({
          where: { projectId, state: "ready" },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: room,
        })
      : [];
    const leaseUntil = new Date(now.getTime() + 15 * 60_000);
    const tasks = [];
    for (const t of rows)
      tasks.push(
        await move(tx, c, t, "leased", {
          owner: c.actor,
          leaseUntil,
          attempts: { increment: 1 },
          result: null,
        }),
      );
    return { tasks, expired: expired.length };
  });
}
export function finishTask(c: Caller, input: z.infer<typeof finish>) {
  return locked(c, input.projectId, async (tx) => {
    const t = await tx.salesTask.findFirst({
      where: { id: input.taskId, projectId: input.projectId, owner: c.actor },
    });
    if (t && t.revision === input.revision + 1 && t.state === input.state && t.result === input.result)
      return { id: t.id, state: t.state, revision: t.revision };
    if (
      !t ||
      t.state !== "leased" ||
      t.revision !== input.revision ||
      !t.leaseUntil ||
      t.leaseUntil <= new Date()
    )
      throw new OpError("Lease missing, expired or changed. Refresh work.", 409);
    // An in-flight owner can still leave a receipt during a pause.
    return move(tx, c, t, input.state, { leaseUntil: null, result: input.result });
  });
}
export function returnTask(c: Caller, input: z.infer<typeof release>) {
  return locked(c, input.projectId, async (tx) => {
    const t = await tx.salesTask.findFirst({
      where: { id: input.taskId, projectId: input.projectId, revision: input.revision },
    });
    if (!t || !(t.state === "held" || (t.state === "leased" && t.leaseUntil && t.leaseUntil <= new Date())))
      throw new OpError("Only a reconciled hold or expired lease can return to the queue.", 409);
    return move(tx, c, t, "ready", { owner: null, leaseUntil: null, result: null });
  });
}
export function configure(c: Caller, { projectId, ...data }: z.infer<typeof controls>) {
  return locked(c, projectId, (tx) =>
    tx.salesProject.update({ where: { id: projectId }, data, select: fields }),
  );
}

export async function readWork(c: Caller, { projectId, cursor, state }: z.infer<typeof query>) {
  if (!projectId) {
    const projects = await prisma.salesProject.findMany({
      where: { userId: c.userId, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: 31,
      select: { ...fields, _count: { select: { tasks: true } } },
    });
    return { projects: projects.slice(0, 30), next: projects.length > 30 ? projects[29].id : null };
  }
  const project = await prisma.salesProject.findFirst({
    where: { id: projectId, userId: c.userId },
    select: fields,
  });
  if (!project) throw new OpError("Project not found.", 404);
  // An expired lease needs review immediately, even on paused projects and
  // before another claim persists the hold. Reads must never change the ledger.
  const now = new Date();
  const expired = { state: "leased", leaseUntil: { lte: now } };
  const filter: Prisma.SalesTaskWhereInput =
    state === "held"
      ? { OR: [{ state }, expired] }
      : state === "leased"
        ? { state, leaseUntil: { gt: now } }
        : { state };
  const countStates = prisma.salesTask.groupBy({
    by: ["state"],
    where: { projectId },
    _count: { _all: true },
  });
  const [counts, overdue, rows] = await prisma.$transaction(
    [
      countStates,
      prisma.salesTask.count({ where: { projectId, ...expired } }),
      prisma.salesTask.findMany({
        where: { projectId, ...filter, ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: "asc" },
        select: { ...compact, owner: true },
        take: 31,
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  const totals = Object.fromEntries(counts.map((x) => [x.state, x._count._all]));
  if (overdue) {
    totals.leased -= overdue;
    totals.held = (totals.held ?? 0) + overdue;
  }
  return {
    project,
    counts: totals,
    tasks: rows
      .slice(0, 30)
      .map(({ owner, ...t }) =>
        t.state === "leased" && t.leaseUntil && t.leaseUntil <= now
          ? { ...t, state: "held", leaseUntil: null, result: expiredReason, mine: false }
          : { ...t, mine: owner === c.actor },
      ),
    next: rows.length > 30 ? rows[29].id : null,
  };
}
