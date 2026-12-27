import type { Prisma, SalesResearchRequest } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { runResearch, checkSpec, routeFor, workbookCheck, type ResearchJob } from "./research-spec";
import { authorizedOrg, hash, withResearchCaller, type ResearchCaller } from "./research-ledger";
import { requireResearchLease, lockResearchProject, readResearchJob } from "./research-lease";
import { cacheEnabled, readMatches } from "./research-execution";
import { accounts, prospects, addresses } from "./treg";
import { blockedFields } from "./research-access";
import { fullIdentity, normalize } from "./candidates";
import { unlock } from "./work-intake";
import { audience } from "./live";

type Tx = Prisma.TransactionClient;
type Caller = Pick<ResearchCaller, "actor" | "userId">;
type Port = Parameters<typeof accounts>[2];
const refusing = () => new OpError("Research does not match this task. Review the original receipt.", 409);
type Outcome = {
  id: string;
  revision: number;
  state: string;
  operationId: string;
  costMicros: number | null;
  unlocked: number;
  replayed: boolean;
  summary: string;
};
type Control = { finished: Outcome } | { pending: boolean };

async function verifiedMatches(tx: Tx, c: Caller, job: ResearchJob, row: SalesResearchRequest) {
  if (workbookCheck(job.check)) return (await import("./workbook/subject")).verifiedSubject(tx, c, job, row);
  const value = readMatches(row);
  if (!value) return 0;
  const host = job.check.domain;
  if (job.check.mode === "company") {
    return value.kind === "company" &&
      value.preview.companies.length === 1 &&
      value.preview.companies[0].domain === host &&
      !(await blockedFields(tx, c.userId, [host])).has(host)
      ? 1
      : 0;
  }
  if (value.kind !== "person") return 0;
  const people = value.preview.people.filter(
    (p) =>
      p.domain === host &&
      fullIdentity(p.name) &&
      (!job.check.title || normalize(p.title) === normalize(job.check.title)),
  );
  const withheld = await blockedFields(
    tx,
    c.userId,
    [host],
    people.flatMap((p) => (p.email ? [p.email] : [])),
  );
  if (withheld.has(host)) return 0;
  return people.filter((p) => !p.email || !withheld.has(p.email)).length;
}

// A report is derived from the ledger after provider I/O. It never trusts
// a count, receipt, returned fields or a success flag supplied by a worker.
async function advance(c: Caller, job: ResearchJob, recovery?: number): Promise<Control> {
  return prisma.$transaction(
    async (tx) => {
      await lockResearchProject(tx, c.userId, job.projectId);
      const recover = recovery !== undefined;
      const orgId = await authorizedOrg(tx, c, recover || c.actor.startsWith("human:"));
      const current = await readResearchJob(tx, c, job);
      const row = await tx.salesResearchRequest.findUnique({
        where: { workTaskId_workRevision: { workTaskId: job.taskId, workRevision: job.revision } },
      });
      if (
        row &&
        (row.userId !== c.userId ||
          row.orgId !== orgId ||
          row.operation !== routeFor(job.check) ||
          row.ceilingMicros !== job.check.maxCostMicros ||
          (!recover && row.actorHash !== hash(c.userId + "|" + c.actor)))
      )
        throw refusing();
      if (!recover && current.owner !== c.actor) throw refusing();
      const expected = recovery ?? job.revision;
      if (
        row &&
        current.revision === expected + 1 &&
        (current.state === "held" || current.state === "done")
      ) {
        const last = await tx.salesReceipt.findUnique({
          where: { taskId_revision: { taskId: job.taskId, revision: current.revision } },
        });
        if (last?.action === (recover ? "apply_research" : "run_research") && last.actor === c.actor) {
          return {
            finished: {
              id: job.taskId,
              revision: current.revision,
              state: current.state,
              operationId: row.id,
              costMicros: row.costMicros,
              unlocked: 0,
              replayed: true,
              summary: current.result ?? "",
            },
          };
        }
      }
      if (recover) {
        if (!row || current.revision !== recovery || current.state !== "held" || row.state !== "settled")
          throw new OpError("Only a current hold with a settled receipt can be reconciled.", 409);
        const latest = await tx.salesResearchRequest.findFirst({
          where: { workTaskId: job.taskId, userId: c.userId },
          orderBy: { workRevision: "desc" },
          select: { id: true },
        });
        if (latest?.id !== row.id) throw refusing();
      } else await requireResearchLease(tx, c, job, !!row);
      if (!row) return { pending: false };
      if (row.state === "reserved" || row.state === "running") return { pending: true };
      const clean =
        row.state === "settled" &&
        row.receiptId &&
        row.costMicros !== null &&
        row.costMicros >= 0 &&
        row.costMicros <= job.check.maxCostMicros;
      const count = clean ? await verifiedMatches(tx, c, job, row) : 0;
      const done = count > 0;
      if (recover && !done)
        throw new OpError("A current receipt with eligible matches is required. No funds reserved.", 409);
      const state = done ? "done" : "held";
      const summary = done
        ? "Treg confirmed " +
          count +
          (job.check.mode === "company" || job.check.mode === "workbookCompany"
            ? " company."
            : count === 1
              ? " named person."
              : " named people.") +
          " Review before saving."
        : row.state === "released"
          ? "Research refused. Check the provider and budget before requeue."
          : row.state === "settled"
            ? "No eligible evidence. Review the receipt before further work."
            : "Unconfirmed effect. Reconcile in Research before further work.";
      const changed = await tx.$executeRaw`
     UPDATE scalar_sales_tasks SET state=${state},result=${summary},revision=revision+1,
       "leaseUntil"=NULL,"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
     WHERE "projectId"=${job.projectId} AND id=${job.taskId} AND revision=${expected}
       AND ((${recover}::boolean AND state='held') OR
           (NOT ${recover}::boolean AND state='leased' AND owner=${c.actor}
             AND "leaseUntil" > (clock_timestamp() AT TIME ZONE 'UTC')))`;
      if (changed !== 1) throw refusing();
      await tx.salesReceipt.create({
        data: {
          taskId: job.taskId,
          revision: expected + 1,
          actor: c.actor,
          state,
          action: recover ? "apply_research" : "run_research",
          evidence: summary,
        },
      });
      const unlocked = done ? await unlock(tx, job.projectId, [job.taskId]) : 0;
      if (process.env.SCALAR_LIVE_POSTGRES_URL)
        await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(c.userId)})`;
      return {
        finished: {
          id: job.taskId,
          revision: expected + 1,
          state,
          operationId: row.id,
          costMicros: row.costMicros,
          unlocked,
          replayed: false,
          summary,
        },
      };
    },
    { maxWait: 5000, timeout: 10000 },
  );
}

export async function executeResearch(c: Caller, input: ResearchJob, port?: Port) {
  const job = runResearch.parse(input);
  const check = checkSpec(job.check);
  const prior = await advance(c, job);
  if ("finished" in prior) return prior.finished;
  if (prior.pending) throw new OpError("Research in progress. Check the same lease again.", 409);
  if (!cacheEnabled())
    throw new OpError("Verified research tasks require encrypted review to be available.", 409);
  const fullName = workbookCheck(check)
    ? await prisma.$transaction(async (tx) => {
        await authorizedOrg(tx, c, c.actor.startsWith("human:"));
        await requireResearchLease(tx, c, job);
        return (await import("./workbook/subject")).lookupName(tx, c, job);
      })
    : undefined;
  let failure: unknown;
  try {
    await withResearchCaller({ ...c, job }, () =>
      check.mode === "workbookProfile"
        ? prospects(
            c.userId,
            { mode: "enrich", fullName, domain: check.domain, maxCostMicros: check.maxCostMicros },
            port,
          )
        : check.mode === "workbookEmail"
          ? addresses(
              c.userId,
              { mode: "find", fullName, domain: check.domain, maxCostMicros: check.maxCostMicros },
              port,
            )
          : check.mode === "company" || check.mode === "workbookCompany"
            ? accounts(
                c.userId,
                { mode: "enrich", domain: check.domain, maxCostMicros: check.maxCostMicros },
                port,
              )
            : prospects(
                c.userId,
                {
                  mode: "source",
                  domain: check.domain,
                  title: check.title,
                  limit: check.limit,
                  maxCostMicros: check.maxCostMicros,
                },
                port,
              ),
    );
  } catch (error) {
    failure = error;
  }
  const next = await advance(c, job);
  if ("finished" in next) return next.finished;
  if (next.pending) throw new OpError("Research in progress. Check the same lease again.", 409);
  throw failure instanceof OpError ? failure : refusing();
}

export const recoverResearch = runResearch.extend({ heldRevision: runResearch.shape.revision });
export async function applyResearch(c: Caller, input: ResearchJob & { heldRevision: number }) {
  const { heldRevision, ...job } = recoverResearch.parse(input);
  checkSpec(job.check);
  const state = await advance(c, job, heldRevision);
  if (!("finished" in state)) throw refusing();
  return state.finished;
}
