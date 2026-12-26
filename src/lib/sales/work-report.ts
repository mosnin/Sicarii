import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { compact, databaseNow } from "./work-dispatch";
import { unlock } from "./work-intake";

const id = z.string().uuid();
const result = z
  .object({
    taskId: id,
    revision: z.number().int().min(1).max(2147483646),
    state: z.enum(["done", "held"]),
    result: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .refine((v) => !v.includes("\0"), "Invalid result."),
  })
  .strict();
export const finish = result.extend({ projectId: id });
export const report = z.object({ projectId: id, results: z.array(result).min(1).max(20) }).strict();
type Tx = Prisma.TransactionClient;
type Response = Prisma.SalesTaskGetPayload<{ select: typeof compact }>;

const conflict = () => new OpError("Lease missing, expired or changed. Refresh work.", 409);

export async function recordTasks(tx: Tx, actor: string, { projectId, results }: z.infer<typeof report>) {
  const ids = results.map((r) => r.taskId);
  if (new Set(ids).size !== ids.length) throw new OpError("Duplicate completion.");
  const owned = await tx.salesTask.findMany({
    where: { id: { in: ids }, projectId, owner: actor },
    select: compact,
  });
  const changed: z.infer<typeof result>[] = [];
  const known = new Map(owned.map((t) => [t.id, t]));
  const now = await databaseNow(tx);
  for (const r of results) {
    const t = known.get(r.taskId);
    if (t && t.revision === r.revision + 1 && t.state === r.state && t.result === r.result) continue;
    if (t?.check != null && r.state === "done")
      throw new OpError(
        "This task requires a verified Treg result. Use sales_run_research or place a hold.",
        409,
      );
    if (!t || t.state !== "leased" || t.revision !== r.revision || !t.leaseUntil || t.leaseUntil <= now)
      throw conflict();
    changed.push(r);
  }
  if (changed.length) {
    // Atomically validate the current revisions and time even when a
    // paused project lets in-flight owners finish. Any miss rolls back
    // the entire report. Input travels as a bound parameter.
    const saved = await tx.$queryRaw<Response[]>`
      WITH reports AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(changed)}::jsonb)
          AS x("taskId" text,revision int,state text,result text)
      ), finished AS (
        UPDATE scalar_sales_tasks t SET state=r.state, result=r.result,
          "leaseUntil"=NULL,revision=t.revision+1,"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
        FROM reports r
        WHERE t.id=r."taskId" AND t."projectId"=${projectId} AND t.owner=${actor}
          AND t.revision=r.revision AND t.state='leased'
          AND t."leaseUntil" > (clock_timestamp() AT TIME ZONE 'UTC')
        RETURNING t.*
      ), receipts AS (
        INSERT INTO scalar_sales_receipts (id,"taskId",revision,state,actor,action,evidence)
        SELECT gen_random_uuid()::text,id,revision,state,${actor},'report',result FROM finished
      )
      SELECT id,"requestKey",title,kind,"check",state,revision,"leaseUntil",attempts,result,"estimateSeconds","dueAt"
      FROM finished`;
    if (saved.length !== changed.length) throw conflict();
    for (const t of saved) known.set(t.id, t);
  }
  const unlocked = await unlock(
    tx,
    projectId,
    changed.filter((r) => r.state === "done").map((r) => r.taskId),
  );
  return { tasks: ids.map((id) => known.get(id)!), replayed: ids.length - changed.length, unlocked };
}

export const renew = z.object({ projectId: id, taskId: id, revision: z.number().int().positive() }).strict();
export async function renewLease(
  tx: Tx,
  actor: string,
  input: z.infer<typeof renew>,
  expiresAt: Date | null = null,
) {
  const t = await tx.salesTask.findFirst({
    where: { id: input.taskId, projectId: input.projectId, owner: actor, state: "leased" },
    select: {
      ...compact,
      leaseStartedAt: true,
      receipts: { orderBy: { revision: "desc" }, take: 1, select: { action: true } },
    },
  });
  const now = await databaseNow(tx);
  if (!t || !t.leaseUntil || t.leaseUntil <= now || !t.leaseStartedAt) throw conflict();
  if (t.revision === input.revision + 1 && t.receipts[0]?.action === "renew")
    return { id: t.id, revision: t.revision, leaseUntil: t.leaseUntil, replayed: true };
  if (t.revision !== input.revision) throw conflict();
  if (
    t.check != null &&
    (await tx.salesResearchRequest.findFirst({
      where: { workTaskId: t.id, workRevision: t.revision },
      select: { id: true },
    }))
  )
    throw new OpError("Research started. Check the original lease instead of renewing.", 409);
  if (+t.leaseUntil - +now > 300000)
    throw new OpError("Renew during the last five minutes of an active lease.", 409);
  if (expiresAt && +expiresAt <= +t.leaseUntil)
    throw new OpError("This lease ends at key expiry. Finish or hold this task.", 409);
  const next = Math.min(
    +t.leaseUntil + 900000,
    +t.leaseStartedAt + 3600000,
    expiresAt?.getTime() ?? Infinity,
  );
  if (next <= +t.leaseUntil)
    throw new OpError("One-hour lease limit reached. Finish or hold this task.", 409);
  const updated = await tx.salesTask.update({
    where: { id: t.id, revision: t.revision },
    data: {
      leaseUntil: new Date(next),
      revision: { increment: 1 },
      receipts: { create: { actor, state: "leased", action: "renew", revision: t.revision + 1 } },
    },
    select: { id: true, revision: true, leaseUntil: true },
  });
  return { ...updated, replayed: false };
}
