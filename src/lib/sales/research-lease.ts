import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { type ResearchJob, sameCheck, routeFor, workbookCheck } from "./research-spec";

type Tx = Prisma.TransactionClient;
type Caller = { userId: string; actor: string };
const stale = () => new OpError("Research lease changed. Refresh the task and check its receipt.", 409);

// Follow the same lock order as claim, governance and reporting.
// An effect is authorized when its reservation commits. Never hold a
// project connection open over a provider call.
export async function lockResearchProject(tx: Tx, userId: string, projectId: string) {
  const [project] = await tx.$queryRaw<{ paused: boolean }[]>`
    SELECT paused FROM scalar_sales_projects
    WHERE id=${projectId} AND "userId"=${userId} FOR UPDATE`;
  if (!project) throw new OpError("Project not found.", 404);
  if (project.paused) throw new OpError("Project paused. Check the research receipt before resuming.", 409);
}

export async function readResearchJob(tx: Tx, c: Caller, job: ResearchJob) {
  const row = await tx.salesTask.findFirst({
    where: { id: job.taskId, projectId: job.projectId, project: { userId: c.userId }, kind: "research" },
    select: {
      id: true,
      owner: true,
      revision: true,
      state: true,
      leaseUntil: true,
      check: true,
      result: true,
    },
  });
  if (!row || !sameCheck(row.check, job.check)) throw stale();
  return row;
}

export async function requireResearchLease(tx: Tx, c: Caller, job: ResearchJob, settling = false) {
  const row = await readResearchJob(tx, c, job);
  if (row.owner !== c.actor || row.revision !== job.revision || row.state !== "leased" || !row.leaseUntil)
    throw stale();
  if (
    !settling &&
    (await tx.suppression.findFirst({
      where: { userId: c.userId, kind: "DOMAIN", value: job.check.domain, undoneAt: null },
      select: { id: true },
    }))
  )
    throw new OpError("Domain suppressed. Hold the task.", 409);
  const [clock] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at`;
  if (row.leaseUntil <= clock.at) throw stale();
  return row;
}

export async function validateReservation(
  tx: Tx,
  c: Caller,
  job: ResearchJob,
  q: import("./research-ledger").Reservation,
) {
  if (routeFor(job.check) !== q.operation || job.check.maxCostMicros !== q.ceilingMicros) throw stale();
  await requireResearchLease(tx, c, job);
  if (workbookCheck(job.check)) await (await import("./workbook/subject")).validateSubject(tx, c, job, q);
  const previous = await tx.salesResearchRequest.findFirst({
    where: {
      userId: c.userId,
      workTaskId: job.taskId,
      workRevision: { not: job.revision },
      state: { not: "released" },
    },
    select: { id: true },
  });
  if (previous)
    throw new OpError(
      "An earlier attempt still has a receipt or hold. Review it before any further action.",
      409,
    );
}
