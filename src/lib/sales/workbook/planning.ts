import { OpError } from "@/lib/op-error";
import { author, digest, parse, read, write, type Tx, type Caller } from "../records/access";
import { agentCapacity } from "../research-ledger";
import { workAccess } from "../authority";
import { routeFor, type Check } from "../research-spec";
import { insertTasks } from "../work-intake";
import { execute } from "./evaluate";
import { getBook } from "./books";
import { candidates, subjectTag } from "./subject";
import { planLookupsInput, queueInput, type PlanInput, type Attribute } from "./contract";

const stale = () => new OpError("The plan changed. Review records, budget and project again.", 409);
type Item = {
  id: string;
  sequence: number;
  assignment: string;
  subject: string;
  check: Check;
  key: string;
  requested: Attribute[];
};
async function build(tx: Tx, c: Caller, q: PlanInput, writing: boolean) {
  const { workbook, projectId, rows, maxCallMicros, includeReview } = q;
  // Project-scoped keys may neither resolve workbook data nor spend.
  await workAccess(tx, c, {
    admin: c.actor.startsWith("human:"),
    projectId,
    tool: writing ? "sales_queue_workbook" : "sales_workbook_plan",
  });
  const project = await tx.salesProject.findFirst({
    where: { id: projectId, userId: c.userId },
    select: { id: true, paused: true, revision: true },
  });
  if (!project) throw new OpError("Project unavailable in this workspace.", 404);
  const book = await getBook(tx, c, workbook.id, writing);
  if (book.visibility !== "WORKSPACE")
    throw new OpError("Only shared workbooks can create project tasks.", 403);
  const {
    definition: d,
    table,
    entities,
    trails,
    deadline,
  } = await execute(tx, c, { workbook, rows, reuse: true }, writing);
  const fields = d.columns.filter((col) => col.kind === "enrichment");
  const wanted = new Map<string, Attribute[]>();
  for (const row of table.rows) {
    // Only absent or expired evidence warrants fresh work. A blank result
    // is still a checked result. A missing prerequisite must be fixed first.
    const attrs = fields.flatMap((col) => {
      const issue = row.issues?.find((x) => x.column === col.id)?.issue;
      return issue === "no_receipt" || issue === "expired" ? [col.attribute] : [];
    });
    if (attrs.length) wanted.set(row.id, [...new Set(attrs)]);
  }
  const checks = await candidates(tx, c, d.kind, entities, wanted, maxCallMicros);
  const assignment = (id: string) => digest(["assignment-v1", c.userId, workbook.id, workbook.revision, id]);
  const prior = wanted.size
    ? await tx.salesWorkbookRow.findMany({
        where: { userId: c.userId, assignment: { in: [...wanted.keys()].map(assignment) } },
        select: { recordId: true, taskId: true, projectId: true, task: { select: { state: true } } },
      })
    : [];
  const assigned = new Map(prior.map((v) => [v.recordId, v]));
  const ready: Item[] = [];
  const items = rows.map(({ id }, sequence) => {
    const receipt = table.rows[sequence].receipt;
    if (receipt && !wanted.has(id)) return { id, reason: "current", operationId: receipt.operationId };
    const existing = assigned.get(id);
    if (existing)
      return {
        id,
        reason: "assigned",
        projectId: existing.projectId,
        taskId: existing.taskId,
        state: existing.task?.state,
      };
    const result = checks.get(id);
    if (!result) return { id, reason: "no_request" };
    if (result.issue) return { id, reason: result.issue };
    const requested = wanted.get(id)!;
    const trail = { ...trails[sequence], requested };
    const subject = subjectTag(workbook, entities.get(id)!, result.target, trail);
    const { check } = result.target;
    const tag = assignment(id);
    const key = "workbook:" + tag;
    ready.push({ id, sequence, check, subject, assignment: tag, key, requested });
    return { id, requested, domain: check.domain, source: routeFor(check), reason: "eligible" };
  });
  // Enforce the sum of ceilings over every queued batch and project on the
  // current revision. No rounding, silent truncation or refunds on retry.
  const remainingMicros = Math.max(0, d.maxCostMicros - book.queuedMicros);
  const maximumMicros = ready.length * maxCallMicros;
  const summary = {
    lookups: ready.length,
    reviews: includeReview ? ready.length : 0,
    maxCallMicros,
    maximumMicros,
    remainingMicros,
    revisionLimitMicros: d.maxCostMicros,
    allocatedMicros: book.queuedMicros,
    costMicros: 0,
  };
  const review = digest([
    "workbook-plan-v1",
    table.review,
    project.id,
    project.revision,
    project.paused,
    summary,
    items,
    ready,
  ]);
  // Allow plans spanning more than one day. Avoid invalidating the review
  // when another worker releases funds. Always recheck the per-call ceiling.
  const capacity = await agentCapacity(tx, c, maxCallMicros, ready.length);
  const plan = {
    review,
    capacity,
    items,
    summary,
    paused: project.paused,
    canQueue:
      capacity.perCallAllowed && !project.paused && ready.length > 0 && maximumMicros <= remainingMicros,
  };
  return { plan, ready, trails, kind: d.kind, deadline };
}
export function planLookups(c: Caller, raw: unknown) {
  const q = parse(planLookupsInput, raw);
  return read(c, "sales_workbook_plan", async (tx) => (await build(tx, c, q, false)).plan);
}
export function queueLookups(c: Caller, raw: unknown) {
  const q = parse(queueInput, raw);
  const { workbook, projectId } = q;
  return write(
    c,
    "sales_queue_workbook",
    q,
    c.actor.startsWith("human:"),
    async (tx, batch) => {
      const { plan, ready, trails, kind, deadline } = await build(tx, c, q, true);
      if (q.review !== plan.review || !plan.canQueue) throw stale();
      const { summary } = plan;
      const tasks = ready.flatMap(({ key, check }) => [
        { key, kind: "research" as const, title: "Check workbook evidence at " + check.domain, check },
        ...(q.includeReview
          ? [
              {
                key: key + ":review",
                kind: "review" as const,
                title: "Review workbook evidence at " + check.domain,
                dependsOn: [key],
              },
            ]
          : []),
      ]);
      if (tasks.some((t) => t.title.length > 240))
        throw new OpError("Use a shorter domain for project tasks.");
      const intake = await insertTasks(tx, c.actor, { projectId, tasks }, "workbook");
      if (intake.added !== tasks.length) throw stale();
      const matches = await tx.salesTask.findMany({
        where: { projectId, requestKey: { in: ready.map((t) => t.key) } },
        select: { id: true, requestKey: true },
      });
      const taskIds = new Map(matches.map((t) => [t.requestKey, t.id]));
      if (taskIds.size !== ready.length) throw stale();
      const run = await tx.salesWorkbookRun.create({
        data: {
          userId: c.userId,
          bookId: workbook.id,
          revision: workbook.revision,
          actor: author(c),
          action: "QUEUE",
          batch,
          review: plan.review,
          summary,
        },
      });
      await tx.salesWorkbookRow.createMany({
        data: ready.map(({ id, sequence, key, subject, assignment, requested }) => ({
          runId: run.id,
          userId: c.userId,
          recordKind: kind,
          recordId: id,
          ...(kind === "contact" ? { contactId: id } : { entityId: id }),
          sequence,
          trail: { ...trails[sequence], requested },
          projectId,
          taskId: taskIds.get(key)!,
          subject,
          assignment,
        })),
      });
      const updated = await tx.salesWorkbook.updateMany({
        where: {
          id: workbook.id,
          userId: c.userId,
          revision: workbook.revision,
          archivedAt: null,
          queuedMicros: summary.allocatedMicros,
        },
        data: { queuedMicros: { increment: summary.maximumMicros } },
      });
      if (updated.count !== 1 || Date.now() >= deadline) throw stale();
      return {
        id: run.id,
        revision: workbook.revision,
        queued: summary.lookups,
        reviews: summary.reviews,
        maximumMicros: summary.maximumMicros,
        skipped: q.rows.length - ready.length,
      };
    },
    async (tx) => {
      // Use the same project -> principal -> workbook lock order as paid leases.
      const [p] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM scalar_sales_projects WHERE id=${projectId} AND "userId"=${c.userId} FOR UPDATE`;
      if (!p) throw new OpError("Project unavailable in this workspace.", 404);
    },
  );
}
