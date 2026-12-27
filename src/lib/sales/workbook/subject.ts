import { z } from "zod";
import type { SalesResearchRequest } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { digest, type Caller, type Tx } from "../records/access";
import type { Kind } from "../records/contract";
import { current, cellKey } from "../records/values";
import { normalize, displayField } from "../candidates";
import { aligned, known } from "../research-company";
import { blockedFields } from "../research-access";
import { routeFor, type ResearchJob, type Check } from "../research-spec";
import { fingerprint, type Reservation } from "../research-ledger";
import { identity, sources, evidence, evidenceCell, type RecordSource } from "./evidence";
import { references } from "./formula";
import { recipe, getBook } from "./books";
import { enrichment, type Attribute } from "./contract";

const changed = () =>
  new OpError("Workbook, record or lookup eligibility changed. Review this task before spending.", 409);
type Person = NonNullable<ReturnType<typeof identity>>;
type Target = { who: Person; check: Check };
type Verdict =
  | { target: Target; issue?: never }
  | { issue: "identity" | "ambiguous" | "suppressed" | "address_required"; target?: never };

// One bounded set of checks per batch. A name and employer alone can match
// two people at the same firm. Only a verified work address can disambiguate
// them, and the returned evidence must match again after the paid call.
export async function candidates(
  tx: Tx,
  c: Caller,
  kind: Kind,
  records: Map<string, RecordSource>,
  columns: Map<string, Attribute[]>,
  maxCostMicros: number,
) {
  const list = [...records.values()]
    .filter((r) => columns.has(r.id))
    .map((r) => ({ r, who: identity(r, kind) }));
  const hosts = [...new Set(list.flatMap((x) => x.who?.domain ?? []))];
  const emails = list.flatMap((x) => x.who?.email ?? []);
  const companies = kind === "company" ? await known(tx, c.userId, hosts) : [];
  const employers = list.flatMap((x) => (x.r.entityId && !x.who?.email ? x.r.entityId : []));
  const contacts =
    kind === "contact" && list.length
      ? await tx.contact.findMany({
          where: {
            userId: c.userId,
            OR: [{ email: { in: emails, mode: "insensitive" } }, { entityId: { in: employers } }],
          },
          select: { id: true, name: true, email: true, entityId: true },
          take: 501,
        })
      : [];
  const blocked = hosts.length ? await blockedFields(tx, c.userId, hosts, emails) : new Set<string>();
  const checks = new Map<string, Verdict>();
  function assess(r: RecordSource, who: Person | null): Verdict {
    if (!who || !displayField(who.name, kind === "contact" ? 120 : 200)) return { issue: "identity" };
    const { domain, email, name } = who;
    if (blocked.has(domain) || (email && blocked.has(email))) return { issue: "suppressed" };
    if (kind === "company") {
      if (aligned(companies, { domain, name }) !== r.id) return { issue: "ambiguous" };
    } else {
      if (
        contacts.length > 500 ||
        contacts.some(
          (other) =>
            other.id !== r.id &&
            (email
              ? other.email?.trim().toLowerCase() === email
              : other.entityId === r.entityId && other.name && normalize(other.name) === normalize(name)),
        )
      )
        return { issue: "ambiguous" };
      if (!email && !columns.get(r.id)?.includes("workEmail")) return { issue: "address_required" };
    }
    const mode = kind === "company" ? "workbookCompany" : email ? "workbookProfile" : "workbookEmail";
    return { target: { who, check: { domain, mode, maxCostMicros } } };
  }
  for (const { r, who } of list) checks.set(r.id, assess(r, who));
  return checks;
}
const state = z.object({
  updatedAt: z.string(),
  reads: z.array(z.object({ fieldId: z.string(), revision: z.number().int() })),
  requested: z.array(enrichment).nonempty(),
});
export function subjectTag(
  book: { id: string; revision: number },
  r: RecordSource,
  t: Target,
  trail: z.infer<typeof state>,
) {
  return digest([
    "target-v1",
    book.id,
    book.revision,
    r.id,
    r.entityId,
    t.who,
    t.check,
    trail.updatedAt,
    trail.reads,
    trail.requested,
  ]);
}
// Project keys see only a company domain, a route and a ceiling. Resolve
// personal data inside this workspace immediately before the reservation.
async function loadSubject(tx: Tx, c: Caller, job: ResearchJob, writing: boolean) {
  const row = await tx.salesWorkbookRow.findFirst({
    where: { taskId: job.taskId, projectId: job.projectId, userId: c.userId, run: { action: "QUEUE" } },
    select: {
      recordId: true,
      recordKind: true,
      subject: true,
      trail: true,
      run: { select: { bookId: true, revision: true } },
    },
  });
  if (!row) throw changed();
  const pinned = { id: row.run.bookId, revision: row.run.revision };
  const b = await getBook(tx, c, pinned.id, writing);
  if (b.visibility !== "WORKSPACE" || b.recordKind !== row.recordKind) throw changed();
  const d = await recipe(tx, c, pinned);
  const trail = state.parse(row.trail);
  const s = await current(tx, c, d.kind, references(d), new Set([row.recordId]), writing);
  if (
    s.targets.get(row.recordId)?.updatedAt.toISOString() !== trail.updatedAt ||
    trail.reads.some((v) => (s.cells.get(cellKey(v.fieldId, row.recordId))?.revision ?? 0) !== v.revision)
  )
    throw changed();
  const entries = await sources(tx, c, d.kind, [row.recordId], new Set(), writing);
  const records = await candidates(
    tx,
    c,
    d.kind,
    entries,
    new Map([[row.recordId, trail.requested]]),
    job.check.maxCostMicros,
  );
  const t = records.get(row.recordId)?.target;
  if (
    !t ||
    t.check.mode !== job.check.mode ||
    t.check.domain !== job.check.domain ||
    subjectTag(pinned, entries.get(row.recordId)!, t, trail) !== row.subject
  )
    throw changed();
  return { t, entries, trail, d, id: row.recordId };
}
export async function lookupName(tx: Tx, c: Caller, job: ResearchJob) {
  return (await loadSubject(tx, c, job, false)).t.who.name;
}
export async function validateSubject(tx: Tx, c: Caller, job: ResearchJob, q: Reservation) {
  const { t } = await loadSubject(tx, c, job, true);
  const { check } = job;
  const agentId = /^mcp:admetos:(agt_[A-Za-z0-9_]{8,64})$/.exec(c.actor)?.[1];
  const expected = {
    method: "POST",
    path: "/v1/catalog/call",
    body: {
      tool: routeFor(check),
      maxCostMicros: check.maxCostMicros,
      agentId,
      arguments: { domain: check.domain, ...(check.mode !== "workbookCompany" && { full_name: t.who.name }) },
    },
  };
  if (q.fingerprint !== fingerprint(expected)) throw changed();
}
export async function verifiedSubject(tx: Tx, c: Caller, job: ResearchJob, row: SalesResearchRequest) {
  try {
    const { entries, d, id, trail } = await loadSubject(tx, c, job, true);
    const m = await evidence(tx, c, d.kind, [{ id, operationId: row.id }], entries, true);
    const used = d.columns.filter(
      (col) => col.kind === "enrichment" && trail.requested.includes(col.attribute),
    );
    return used.some(
      (col) =>
        col.kind === "enrichment" &&
        !evidenceCell(m.get(id), col.attribute, col.freshForMinutes, Date.now()).issue,
    )
      ? 1
      : 0;
  } catch (e) {
    if (e instanceof OpError && (e.status === 409 || e.status === 404)) return 0;
    throw e;
  }
}
