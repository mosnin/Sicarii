import { OpError } from "@/lib/op-error";
import { author, digest, owner, parse, read, write, type Caller, type Tx } from "../records/access";
import { current, prepare, commitCells, cellKey, type Prepared } from "../records/values";
import { normalize } from "../records/normalize";
import { inputText, type Core } from "../records/contract";
import { evaluate, capture, commit, type Evaluation, type Column } from "./contract";
import { recipe } from "./books";
import { compile, compute, literal, references, type Cell, type Issue } from "./formula";
import { evidence, evidenceCell, sources } from "./evidence";

function blank(): Cell {
  return { issue: "blank" };
}
function text(s: string | null | undefined): Cell {
  if (s == null) return blank();
  return inputText.safeParse(s).success ? { value: s } : { issue: "invalid" };
}
type Proposal = {
  column: string;
  fieldId: string;
  revision: number;
  previous: string | null;
  next: string;
  changed: boolean;
};
type Trail = {
  updatedAt: string;
  reads: { fieldId: string; revision: number }[];
  outcomes: { column: string; issue: Issue }[];
  targets: { fieldId: string; revision: number; changed: boolean }[];
  operationId?: string;
};
const stamp = (n: Date) => n.toISOString();
export async function execute(tx: Tx, c: Caller, q: Evaluation, writing: boolean) {
  if (!!q.workbook === !!q.definition)
    throw new OpError("Choose one saved revision or an inline definition.");
  const d = q.workbook ? await recipe(tx, c, q.workbook, writing) : q.definition!;
  if (Buffer.byteLength(JSON.stringify([d, q.rows])) > 230 * 1024)
    throw new OpError("Use fewer records or shorter inputs.", 413);
  const ids = new Set(q.rows.map((r) => r.id));
  if (ids.size !== q.rows.length) throw new OpError("Each CRM record may appear once.");
  const state = await current(tx, c, d.kind, references(d), ids, writing);
  if (state.targets.size !== ids.size)
    throw new OpError("One or more records are unavailable in this workspace.", 404);
  const plan = compile(d, state.fields);
  const byId = new Map(d.columns.map((col) => [col.id, col]));
  const output = q.columns ?? d.columns.map((col) => col.id);
  if (new Set(output).size !== output.length || output.some((k) => !byId.has(k)))
    throw new OpError("Choose distinct output columns from this workbook.");
  if (!plan.enriched.size && q.rows.some((r) => r.operationId))
    throw new OpError("Remove Treg receipt IDs for this calculation.");
  const core = new Set<Core>(
    d.columns.flatMap((col) => (col.kind === "crm" && col.field.kind === "core" ? [col.field.field] : [])),
  );
  const entities = await sources(tx, c, d.kind, [...ids], core, writing);
  const proofs = await evidence(
    tx,
    c,
    d.kind,
    q.rows,
    entities,
    writing,
    q.reuse ? d.columns.filter((col) => col.kind === "enrichment") : [],
  );
  const now = Date.now();
  const mutations: Prepared[] = [];
  const trails: Trail[] = [];
  const observations: unknown[] = [];
  let unchanged = 0,
    skipped = 0,
    blocked = 0,
    warnings = 0,
    missing = 0,
    verified = 0;
  let deadline = Number.POSITIVE_INFINITY;
  const rows = q.rows.map((row) => {
    const input = new Map<string, Cell>();
    for (const value of row.inputs ?? []) {
      const col = byId.get(value.column);
      if (!col || col.kind !== "input" || col.valueType !== value.type || input.has(value.column))
        throw new OpError("Check the input keys, types and duplicates for this row.");
      try {
        input.set(value.column, { value: literal(value) });
      } catch (err) {
        if (!(err instanceof OpError)) throw err;
        input.set(value.column, { issue: "invalid" });
      }
    }
    const src = entities.get(row.id)!;
    const updatedAt = stamp(state.targets.get(row.id)!.updatedAt);
    const proof = proofs.get(row.id);
    let used = false;
    const reads: { fieldId: string; revision: number }[] = [];
    function get(col: Exclude<Column, { kind: "formula" }>): Cell {
      if (col.kind === "input") return input.get(col.id) ?? blank();
      if (col.kind === "enrichment") {
        const cell = evidenceCell(proof, col.attribute, col.freshForMinutes, now);
        if (proof?.receipt && (!cell.issue || cell.issue === "blank" || cell.issue === "invalid")) {
          used = true;
          deadline = Math.min(deadline, proof.expires, proof.observed + col.freshForMinutes * 60000);
        }
        return cell;
      }
      if (col.field.kind === "core") return text(src.data[col.field.field]);
      const fieldId = col.field.fieldId;
      const f = state.fields.get(fieldId)!;
      const stored = state.cells.get(cellKey(fieldId, row.id));
      reads.push({ fieldId, revision: stored?.revision ?? 0 });
      if (stored?.value == null) return blank();
      if (f.valueType !== "SINGLE_SELECT") return text(stored.value);
      const o = f.options.find((option) => option.id === stored.value && !option.archived);
      return o ? text(o.label) : { issue: "invalid" };
    }
    const cells = compute(plan, get);
    const problems = [...cells].flatMap(([column, cell]) =>
      cell.issue ? [{ column, issue: cell.issue }] : [],
    );
    const errors = problems.filter((p) => p.issue !== "blank").length;
    warnings += errors;
    missing += problems.length - errors;
    const proposals: Proposal[] = [];
    if (errors) blocked++;
    for (const [column, f] of plan.targets) {
      const cell = cells.get(column)!;
      if (cell.issue) {
        skipped++;
        continue;
      }
      const next = normalize(f, {
        type: f.valueType,
        value: f.valueType === "BOOLEAN" ? cell.value === "true" : cell.value,
      });
      const stored = state.cells.get(cellKey(f.fieldId, row.id));
      const changed = stored?.value !== next;
      proposals.push({
        column,
        fieldId: f.fieldId,
        revision: stored?.revision ?? 0,
        previous: stored?.value ?? null,
        next,
        changed,
      });
      if (!changed) unchanged++;
      else mutations.push(prepare(f, row.id, next, stored));
    }
    const receipt = used ? proof?.receipt : undefined;
    if (receipt) verified++;
    const trail: Trail = {
      updatedAt,
      reads,
      outcomes: problems,
      targets: proposals.map((p) => ({ fieldId: p.fieldId, revision: p.revision, changed: p.changed })),
      ...(receipt && { operationId: receipt.operationId }),
    };
    trails.push(trail);
    observations.push([src, trail, [...cells], proposals, receipt ?? null]);
    return {
      id: row.id,
      name: src.data.name ?? null,
      identity: state.targets.get(row.id)!.identity,
      values: output.map((k) => cells.get(k)!.value ?? null),
      ...(problems.length && { issues: problems }),
      ...(proposals.length && { proposals }),
      ...(receipt && { receipt }),
    };
  });
  const summary = {
    rows: rows.length,
    columns: d.columns.length,
    changes: mutations.length,
    unchanged,
    skipped,
    blocked,
    warnings,
    missing,
    verified,
    costMicros: 0,
  };
  // A discovery preview binds to explicit IDs. Capture and apply must use
  // the pinned receipts and never run a new discovery on commit.
  const pinned = q.rows.map((r, i) =>
    r.operationId || !rows[i].receipt ? r : { ...r, operationId: rows[i].receipt!.operationId },
  );
  const review = digest(["workbook-v1", owner(c), q.workbook ?? null, d, pinned, observations]);
  const table = {
    review,
    summary,
    canApply: !!q.workbook && !blocked && mutations.length > 0,
    columns: output.map((id) => ({ id, label: byId.get(id)!.label, type: plan.types.get(id)! })),
    ...(Number.isFinite(deadline) && { validUntil: new Date(deadline).toISOString() }),
    rows,
  };
  if (Buffer.byteLength(JSON.stringify(table)) > 512 * 1024)
    throw new OpError("Choose fewer columns or records for this calculation.", 413);
  return { table, definition: d, mutations, trails, deadline, entities };
}
export function preview(c: Caller, raw: unknown) {
  const q = parse(evaluate, raw);
  return read(c, "sales_evaluate_workbook", async (tx) => (await execute(tx, c, q, false)).table);
}
export function recordRun(c: Caller, raw: unknown, apply = false) {
  const q = apply ? parse(commit, raw) : parse(capture, raw);
  return write(c, apply ? "workbook_apply" : "sales_capture_workbook", q, apply, async (tx, batch) => {
    const { table, definition, mutations, trails, deadline } = await execute(tx, c, q, true);
    if (table.review !== q.review)
      throw new OpError("The records, evidence or workbook changed. Preview again.", 409);
    if (apply && !table.canApply)
      throw new OpError("Resolve errors and preview at least one changed value.", 409);
    const updated = apply ? await commitCells(tx, c, batch, definition.kind, mutations, "workbook") : 0;
    const run = await tx.salesWorkbookRun.create({
      data: {
        userId: c.userId,
        bookId: q.workbook.id,
        revision: q.workbook.revision,
        actor: author(c),
        batch,
        action: apply ? "APPLY" : "CAPTURE",
        review: q.review,
        summary: table.summary,
      },
    });
    await tx.salesWorkbookRow.createMany({
      data: q.rows.map(({ id }, sequence) => ({
        runId: run.id,
        userId: c.userId,
        recordKind: definition.kind,
        recordId: id,
        ...(definition.kind === "contact" ? { contactId: id } : { entityId: id }),
        sequence,
        trail: trails[sequence],
      })),
    });
    if (Date.now() >= deadline) throw new OpError("Evidence expired. Preview again.", 409);
    return {
      id: run.id,
      revision: q.workbook.revision,
      updated,
      skipped: table.summary.skipped,
      unchanged: table.summary.unchanged,
    };
  });
}
