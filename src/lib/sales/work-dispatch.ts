import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { z } from "zod";
import { key, kinds } from "./work-intake";

type Tx = Prisma.TransactionClient;
export const claim = z.object({
  projectId: z.string().uuid(),
  count: z.number().int().min(1).max(20).default(1),
  requestKey: key.optional(),
  kind: z.enum(kinds).optional(),
  taskId: z.string().uuid().optional(),
  checks: z.enum(["only", "skip"]).optional(),
});
export const compact = {
  id: true,
  requestKey: true,
  title: true,
  kind: true,
  check: true,
  state: true,
  revision: true,
  leaseUntil: true,
  attempts: true,
  result: true,
  estimateSeconds: true,
  dueAt: true,
} as const;
type Assignment = Prisma.SalesTaskGetPayload<{ select: typeof compact }>;
export const brief = <T extends { check: unknown }>(t: T) =>
  t.check == null ? { ...t, check: undefined } : t;
export const expiredReason = "Lease expired. Reconcile effects before returning to the queue.";
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
export async function databaseNow(tx: Tx) {
  const [row] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at`;
  return row.at;
}

// Caller holds the project and workspace locks. Use the database clock
// after acquiring both so queue time and replica skew cannot extend a lease.
export async function allocate(
  tx: Tx,
  actor: string,
  slots: number,
  { projectId, count, kind, taskId, requestKey, checks }: z.infer<typeof claim>,
  expiresAt: Date | null = null,
  canClaimResearch = false,
) {
  const identity = requestKey
    ? { projectId, actorHash: digest(actor), requestHash: digest(requestKey) }
    : null;
  if (taskId && count !== 1) throw new OpError("Choose one task per targeted claim.");
  const manual = checks !== "only";
  const verified = canClaimResearch && checks !== "skip";
  // The default signature is durable across upgrades. Changes to authority
  // may shrink a replay but cannot change the initial list or lease new work.
  const signature = digest(
    JSON.stringify([count, kind ?? null, taskId ?? null, ...(checks ? [checks] : [])]),
  );
  if (identity) {
    const replay = await tx.salesDispatch.findUnique({
      where: { projectId_actorHash_requestHash: identity },
    });
    if (replay) {
      if (replay.signature !== signature)
        throw new OpError("Claim key already used with different options.", 409);
      const active = await tx.salesTask.findMany({
        where: {
          projectId,
          id: { in: replay.taskIds },
          owner: actor,
          state: "leased",
          leaseUntil: { gt: await databaseNow(tx) },
        },
        select: compact,
      });
      // A replay can only recover unchanged, live leases. It can never
      // acquire replacement work or return a task that changed hands.
      const tasks = replay.taskIds.flatMap((id, i) =>
        active.filter(
          (t) => t.id === id && t.revision === replay.revisions[i] && (t.check == null ? manual : verified),
        ),
      );
      return {
        tasks: tasks.map(brief),
        replayed: true,
        expired: replay.expired,
        stale: replay.taskIds.length - tasks.length,
      };
    }
  }
  const now = await databaseNow(tx);
  const expired = await tx.$executeRaw`
    WITH stopped AS (
      UPDATE scalar_sales_tasks SET state='held', revision=revision+1, "leaseUntil"=NULL,
        result=${expiredReason}, "updatedAt"=${now}
      WHERE "projectId"=${projectId} AND state='leased' AND "leaseUntil"<=${now}
      RETURNING id,revision
    )
    INSERT INTO scalar_sales_receipts (id,"taskId",revision,state,actor)
    SELECT gen_random_uuid()::text,id,revision,'held','system:expiry' FROM stopped`;
  const active = await tx.salesTask.count({ where: { projectId, state: "leased" } });
  const room = Math.min(count, Math.max(0, slots - active));
  const until = new Date(Math.min(now.getTime() + 15 * 60000, expiresAt?.getTime() ?? Infinity));
  if (+until <= +now) throw new OpError("Key expired. No work claimed.", 403);
  const tasks: Assignment[] = room
    ? await tx.$queryRaw<Assignment[]>`
    WITH candidates AS (
      SELECT id,ordinal FROM scalar_sales_tasks
      WHERE "projectId"=${projectId} AND state='ready'
        AND (${kind ?? null}::text IS NULL OR kind=${kind ?? null}::text)
        AND (${taskId ?? null}::text IS NULL OR id=${taskId ?? null}::text)
        AND ((${manual}::boolean AND "check" IS NULL) OR (${verified}::boolean AND "check" IS NOT NULL))
      ORDER BY ordinal,id LIMIT ${room}
    ), leased AS (
      UPDATE scalar_sales_tasks t SET state='leased',owner=${actor},"leaseUntil"=${until},"leaseStartedAt"=${now},
        attempts=t.attempts+1,revision=t.revision+1,result=NULL,"updatedAt"=${now}
      FROM candidates c WHERE t.id=c.id AND t.state='ready'
      RETURNING t.*
    ), receipts AS (
      INSERT INTO scalar_sales_receipts (id,"taskId",revision,state,actor)
      SELECT gen_random_uuid()::text,id,revision,'leased',${actor} FROM leased
    )
    SELECT id,"requestKey",title,kind,"check",state,revision,"leaseUntil",attempts,result,"estimateSeconds","dueAt"
    FROM leased ORDER BY ordinal,id`
    : [];
  if (identity)
    await tx.salesDispatch.create({
      data: {
        ...identity,
        signature,
        taskIds: tasks.map((t) => t.id),
        revisions: tasks.map((t) => t.revision),
        expired,
      },
    });
  return { tasks: tasks.map(brief), expired, stale: 0, replayed: false };
}
