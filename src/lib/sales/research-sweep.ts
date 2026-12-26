import { prisma } from "@/lib/prisma";
import { getResearch, isResearchConfigured } from "@/lib/research-operations";
import { observed } from "@/lib/admetos/observability";
import { object } from "./candidates";

type Lookup = (userId: string, task: string) => Promise<unknown>;
type Pending = { userId: string; remoteTaskId: string };
export async function sweepResearch(lookup: Lookup = getResearch) {
  const summary = { checked: 0, completed: 0, failed: 0, unavailable: 0 };
  if (lookup === getResearch && !isResearchConfigured()) return summary;
  // Claim due read-backs across replicas in one statement. Slow providers
  // never hold a row lock, even across timeouts. A crash only defers the
  // next read. Nothing here may start or repeat a billable request.
  const due = await prisma.$queryRaw<Pending[]>`
    WITH due AS (
      SELECT r.id FROM scalar_research_requests r
        JOIN admetos_workspaces w ON w."workspaceId"=r."userId"
        AND w."orgId"=r."orgId" AND w."endedAt" IS NULL AND w.issuer=${process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "") ?? ""}
       WHERE r.state='running' AND r."remoteTaskId" IS NOT NULL AND r."pollAfter" <= CURRENT_TIMESTAMP
       ORDER BY r."pollAfter", r.id
       LIMIT 12 FOR UPDATE OF r SKIP LOCKED
    )
    UPDATE scalar_research_requests r
      SET "pollAfter"=CURRENT_TIMESTAMP+make_interval(secs => LEAST(1800,180*(1<<LEAST(r.polls,4)))),
          polls=r.polls+1
      FROM due WHERE r.id=due.id AND r.state='running'
    RETURNING r."userId",r."remoteTaskId"`;
  if (!due.length) return summary;
  await observed("scalar.research.reconcile", async () => {
    for (let i = 0; i < due.length; i += 4) {
      await Promise.all(
        due.slice(i, i + 4).map(async (row) => {
          summary.checked++;
          try {
            // getResearch checks the original tenant mapping, obtains a
            // read-only result and validates its receipt before settlement.
            const result = object(await lookup(row.userId, row.remoteTaskId));
            if (result.state === "completed") summary.completed++;
            if (result.state === "failed") summary.failed++;
          } catch {
            summary.unavailable++;
          }
        }),
      );
    }
  });
  return summary;
}
