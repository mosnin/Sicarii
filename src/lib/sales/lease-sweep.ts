import { prisma } from "@/lib/prisma";
import { audience } from "./live";
import { expiredReason } from "./work-dispatch";

// Dispatch and reads enforce deadlines immediately. Materialize those same
// holds for quiet projects so receipts and notifications don't depend on a
// second worker polling. Never reclaim a task whose external effect is unknown.
export async function sweepExpiredLeases(limit = 500, projectId?: string) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 2000) throw new RangeError("Invalid sweep limit.");
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ userId: string; count: number }[]>`
      WITH due AS MATERIALIZED (
        SELECT t.id, p."userId" FROM scalar_sales_tasks t
        JOIN scalar_sales_projects p ON p.id=t."projectId"
        WHERE t.state='leased' AND t."leaseUntil" <= (statement_timestamp() AT TIME ZONE 'UTC')
          AND (${projectId ?? null}::text IS NULL OR t."projectId"=${projectId ?? null}::text)
        ORDER BY t."leaseUntil", t.id LIMIT ${limit} FOR UPDATE OF p, t SKIP LOCKED
      ), stopped AS (
        UPDATE scalar_sales_tasks t SET state='held', "leaseUntil"=NULL,
          revision=t.revision+1, result=${expiredReason}, "updatedAt"=statement_timestamp() AT TIME ZONE 'UTC'
        FROM due WHERE t.id=due.id AND t.state='leased'
          AND t."leaseUntil" <= (statement_timestamp() AT TIME ZONE 'UTC')
        RETURNING t.id, t.revision, due."userId"
      ), receipts AS (
        INSERT INTO scalar_sales_receipts (id,"taskId",revision,state,actor)
        SELECT gen_random_uuid()::text,id,revision,'held','system:expiry' FROM stopped
      )
      SELECT "userId",count(*)::int AS count FROM stopped GROUP BY "userId"`;
    if (rows.length && process.env.SCALAR_LIVE_POSTGRES_URL) {
      const channels = rows.map(({ userId }) => audience(userId));
      await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed', channel) FROM unnest(${channels}::text[]) AS channel`;
    }
    return { held: rows.reduce((n, r) => n + r.count, 0), workspaces: rows.length };
  });
}
