import { workAccess } from "./authority";
import { audience } from "./live";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import type { Prisma, SalesTask } from "@/generated/prisma/client";

import { key, insertTasks, batch } from "./work-intake";
import { allocate, claim, brief, compact, databaseNow } from "./work-dispatch";
import { recordTasks, renewLease, finish, report, renew } from "./work-report";
import { fields } from "./work-read";
export { readWork, query, inspect, detail, plan, capacity, humanPlan } from "./work-read";
export { kinds, batch } from "./work-intake";
export { claim } from "./work-dispatch";
export { finish, report, renew } from "./work-report";

const id = z.string().uuid();
export const create = z.object({
  key,
  name: z.string().trim().min(1).max(110),
  slots: z.number().int().min(1).max(64).default(3),
});
export const controls = z.object({
  projectId: id,
  paused: z.boolean(),
  revision: z.number().int().nonnegative().optional(),
  slots: z.number().int().min(1).max(64),
});
export const release = z.object({
  projectId: id,
  taskId: id,
  revision: z.number().int().min(1),
  evidence: z.string().trim().min(4).max(600).optional(),
});
export type Caller = { userId: string; actor: string };
type Tx = Prisma.TransactionClient;
export async function createProject(c: Caller, input: z.infer<typeof create>) {
  const { key: requestKey, ...data } = input;
  const row = await prisma.$transaction(async (tx) => {
    await workAccess(tx, c, { tool: "sales_project" });
    const saved = await tx.salesProject.upsert({
      where: { userId_requestKey: { userId: c.userId, requestKey } },
      create: { userId: c.userId, requestKey, initialSlots: data.slots, ...data },
      update: { requestKey },
      select: { ...fields, initialSlots: true },
    });
    if (saved.name !== input.name || (saved.initialSlots !== null && saved.initialSlots !== input.slots))
      throw new OpError("Project key already used.", 409);
    return saved;
  });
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
  tool: "sales_enqueue" | "sales_claim" | "sales_report" | "sales_finish" | "sales_renew" | "admin",
  fn: (
    tx: Tx,
    p: {
      slots: number;
      paused: boolean;
      revision: number;
      expiresAt: Date | null;
      canClaimResearch: boolean;
    },
  ) => Promise<T>,
  shouldNotify: (result: T) => boolean = () => true,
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
          { slots: number; paused: boolean; revision: number }[]
        >`SELECT slots, paused,revision FROM scalar_sales_projects WHERE id=${projectId} AND "userId"=${c.userId} FOR UPDATE`;
        if (!p) throw new OpError("Project not found.", 404);
        const { binding, key, canClaimResearch } = await workAccess(tx, c, {
          projectId,
          ...(tool === "admin" ? {} : { tool }),
        });
        if (tool === "admin" && binding) await workAccess(tx, c, { admin: true });
        const output = await fn(tx, { ...p, expiresAt: key?.expiresAt ?? null, canClaimResearch });
        if (process.env.SCALAR_LIVE_POSTGRES_URL && shouldNotify(output))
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
export function addTasks(c: Caller, input: z.infer<typeof batch>) {
  return locked(
    c,
    input.projectId,
    "sales_enqueue",
    (tx) => insertTasks(tx, c.actor, input),
    (v) => v.added > 0,
  );
}

async function move(
  tx: Tx,
  c: Caller,
  t: SalesTask,
  state: string,
  patch: Prisma.SalesTaskUpdateInput,
  evidence?: string,
) {
  const row = await tx.salesTask.update({
    where: { id: t.id, revision: t.revision },
    data: {
      ...patch,
      state,
      revision: { increment: 1 },
      receipts: { create: { revision: t.revision + 1, state, actor: c.actor, action: "release", evidence } },
    },
    select: compact,
  });
  return brief(row);
}

export function claimTasks(c: Caller, input: z.infer<typeof claim>) {
  return locked(
    c,
    input.projectId,
    "sales_claim",
    async (tx, p) => {
      if (p.paused) throw new OpError("Project paused.", 409);
      return allocate(tx, c.actor, p.slots, input, p.expiresAt, p.canClaimResearch);
    },
    (v) => !v.replayed && (v.expired > 0 || v.tasks.length > 0),
  );
}

export function reportTasks(c: Caller, input: z.infer<typeof report>) {
  return locked(
    c,
    input.projectId,
    "sales_report",
    async (tx) => {
      const r = await recordTasks(tx, c.actor, input);
      return {
        tasks: r.tasks.map(({ id, state, revision }) => ({ id, state, revision })),
        unlocked: r.unlocked,
        replayed: r.replayed,
      };
    },
    (v) => v.replayed < v.tasks.length,
  );
}

export function finishTask(c: Caller, input: z.infer<typeof finish>) {
  const { projectId, ...result } = input;
  return locked(
    c,
    projectId,
    "sales_finish",
    async (tx) => {
      const r = await recordTasks(tx, c.actor, { projectId, results: [result] });
      return { ...brief(r.tasks[0]), unlocked: r.unlocked, replayed: r.replayed > 0 };
    },
    (v) => !v.replayed,
  );
}
export function extendTask(c: Caller, input: z.infer<typeof renew>) {
  return locked(
    c,
    input.projectId,
    "sales_renew",
    async (tx, p) => {
      if (p.paused) throw new OpError("Project paused.", 409);
      return renewLease(tx, c.actor, input, p.expiresAt);
    },
    (v) => !v.replayed,
  );
}

export function returnTask(c: Caller, input: z.infer<typeof release>) {
  return locked(
    c,
    input.projectId,
    "admin",
    async (tx) => {
      const t = await tx.salesTask.findFirst({
        where: { id: input.taskId, projectId: input.projectId, revision: input.revision },
      });
      if (
        !t ||
        !(
          t.state === "held" ||
          (t.state === "leased" && t.leaseUntil && t.leaseUntil <= (await databaseNow(tx)))
        )
      )
        throw new OpError("Only a reconciled hold or expired lease can return to the queue.", 409);
      if (t.check != null) {
        if (!input.evidence)
          throw new OpError("Record how the research hold was checked before requeue.", 409);
        const prior = await tx.salesResearchRequest.findFirst({
          where: { workTaskId: t.id, state: { not: "released" } },
          select: { id: true },
        });
        if (prior)
          throw new OpError(
            "This task has a research receipt or pending charge. Review the receipt. No repeat lookup was authorized.",
            409,
          );
      }
      return move(
        tx,
        c,
        t,
        "ready",
        { owner: null, leaseUntil: null, leaseStartedAt: null, result: null },
        input.evidence,
      );
    },
    () => true,
  );
}
export function configure(c: Caller, { projectId, revision, ...data }: z.infer<typeof controls>) {
  return locked(
    c,
    projectId,
    "admin",
    async (tx, p) => {
      if (revision !== undefined && p.revision !== revision)
        throw new OpError("Project settings changed. Refresh first.", 409);
      return tx.salesProject.update({
        where: { id: projectId },
        data: { ...data, revision: { increment: 1 } },
        select: fields,
      });
    },
    () => true,
  );
}
