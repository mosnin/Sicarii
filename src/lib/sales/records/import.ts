import { OpError } from "@/lib/op-error";
import { maxChanges, record } from "./contract";
import { previewFile, applyFile, sheet, importedValue, type Import } from "./file";
import { parse, write, read, digest, owner, type Caller, type Tx } from "./access";
import { current, cellKey, commitCells, prepare, pin, type Prepared } from "./values";

type Detail = {
  row: number;
  recordId: string;
  name: string;
  identity: string;
  fieldId: string;
  old: string | null;
  next: string | null;
  revision: number;
  status: "skip" | "invalid" | "stale" | "set" | "clear" | "unchanged";
  error?: string;
};
async function evaluate(tx: Tx, c: Caller, input: Import, writing: boolean) {
  const { kind, csv, mapping } = input;
  const { rows, headers } = sheet(csv);
  if (rows.length * mapping.columns.length > maxChanges)
    throw new OpError("Select at most 500 cells across all mapped rows.", 413);
  const used = new Set<string>();
  function column(key: string) {
    const index = headers.indexOf(key);
    if (index < 0 || used.has(key)) throw new OpError("Use distinct columns from the selected file.");
    used.add(key);
    return index;
  }
  const key = column(mapping.recordIdColumn);
  const refs = new Map<string, number>();
  const mapped = mapping.columns.map((f) => {
    if (refs.has(f.fieldId)) throw new OpError("Map each field once.");
    pin(refs, f);
    return {
      fieldId: f.fieldId,
      index: column(f.sourceColumn),
      expect: f.expectedRevisionColumn ? column(f.expectedRevisionColumn) : null,
      marker: f.clearMarker,
    };
  });
  const ids = new Set<string>();
  for (const [index, r] of rows.entries()) {
    const id = r[key].trim();
    if (!record.shape.id.safeParse(id).success || ids.has(id))
      throw new OpError("Use a unique Scalar record ID on row " + (index + 2) + ".");
    ids.add(id);
  }
  const { fields, targets, cells } = await current(tx, c, kind, refs, ids, writing);
  const details: Detail[] = [];
  const changes: Prepared[] = [];
  for (const [index, line] of rows.entries()) {
    const id = line[key].trim(),
      target = targets.get(id);
    for (const m of mapped) {
      const field = fields.get(m.fieldId)!;
      const cell = cells.get(cellKey(field.fieldId, id));
      const raw = line[m.index];
      const d: Detail = {
        row: index + 2,
        recordId: id,
        name: target?.name?.slice(0, 160) ?? "",
        identity: target?.identity?.slice(0, 180) ?? "",
        fieldId: m.fieldId,
        old: cell?.value ?? null,
        next: null,
        revision: cell?.revision ?? 0,
        status: "skip",
      };
      details.push(d);
      if (!target) {
        d.status = "invalid";
        d.error = "Record unavailable in this workspace.";
        continue;
      }
      if (!raw.trim()) continue;
      if (m.expect !== null && line[m.expect].trim() !== String(d.revision)) {
        d.status = "stale";
        d.error = "The exported revision differs from the current value.";
        continue;
      }
      try {
        d.next = raw === m.marker ? null : importedValue(field, raw);
        if (d.next === d.old) {
          d.status = "unchanged";
          continue;
        }
        d.status = d.next === null ? "clear" : "set";
        changes.push(prepare(field, id, d.next, cell));
      } catch (e) {
        if (!(e instanceof OpError)) throw e;
        d.status = "invalid";
        d.error = e.message;
      }
    }
  }
  const count = (status: Detail["status"]) => details.filter((d) => d.status === status).length;
  const counts = {
    set: count("set"),
    clear: count("clear"),
    skipped: count("skip"),
    invalid: count("invalid"),
    stale: count("stale"),
    unchanged: count("unchanged"),
  };
  const valid = !counts.stale && !counts.invalid && !!changes.length;
  const previewDigest = valid
    ? digest(["file/v1", owner(c), kind, csv, mapping, details, [...targets.values()]])
    : null;
  return { preview: { counts, details, previewDigest }, changes };
}
export function preview(c: Caller, raw: unknown) {
  const q = parse(previewFile, raw);
  return read(c, "sales_fields", async (tx) => (await evaluate(tx, c, q, false)).preview, true);
}
export function importFields(c: Caller, raw: unknown) {
  const q = parse(applyFile, raw);
  return write(c, "import", q, true, async (tx, batch) => {
    const { preview, changes } = await evaluate(tx, c, q, true);
    if (!preview.previewDigest || preview.previewDigest !== q.previewDigest)
      throw new OpError(
        "The file or records changed. Preview the import again. No changes were applied.",
        409,
      );
    const updated = await commitCells(tx, c, batch, q.kind, changes, "csv");
    return { updated, skipped: preview.counts.skipped, unchanged: preview.counts.unchanged };
  });
}
