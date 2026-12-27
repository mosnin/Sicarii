import { OpError } from "@/lib/op-error";
import { toCsv } from "@/lib/csv";
import { csvSafe, sheet } from "../records/file";
import { rows as rowList, type Definition, type Row, type Column } from "./contract";
import type { preview } from "./evaluate";
import { literal } from "./formula";

type Preview = Awaited<ReturnType<typeof preview>>;
type Table = {
  columns: Preview["columns"];
  rows: Array<Pick<Preview["rows"][number], "id" | "values" | "issues">>;
};
const exportCell = (type: string, raw: string) =>
  type === "NUMBER" && /^-?\d+(\.\d+)?$/.test(raw) ? raw : csvSafe(raw);

export function inputs(d: Definition) {
  return d.columns.filter((c) => c.kind === "input");
}
export const usesProof = (d: Definition) => d.columns.some((c) => c.kind === "enrichment");
export function template(d: Definition, rows: Row[]) {
  const cols = inputs(d);
  const proof = usesProof(d);
  const columns = ["id", ...cols.map((c) => c.id), ...(proof ? ["receipt"] : [])];
  const rowsOut = rows.map((r) => {
    const values = new Map(r.inputs?.map((v) => [v.column, v]));
    const cells = cols.map((col) => {
      const v = values.get(col.id);
      const raw = !v ? "" : String(v.value);
      return [col.id, exportCell(col.valueType, raw)];
    });
    return {
      id: r.id,
      ...Object.fromEntries(cells),
      ...(proof && { receipt: csvSafe(r.operationId ?? "") }),
    };
  });
  return toCsv(rowsOut, columns);
}
export function results(t: Table, order: string[], visible: string[]) {
  const records = new Map(t.rows.map((r) => [r.id, r]));
  const columns = t.columns.map((c, index) => ({ ...c, index })).filter((c) => visible.includes(c.id));
  const keys = ["id", ...columns.flatMap((c) => [c.id, c.id + ".issue"])];
  const data = order.map((id) => {
    const row = records.get(id);
    if (!row) throw new OpError("Calculate the selected records again.");
    const values = columns.flatMap((c) => {
      const raw = row.values[c.index] ?? "";
      return [
        [c.id, exportCell(c.type, raw)],
        [c.id + ".issue", row.issues?.find((x) => x.column === c.id)?.issue ?? ""],
      ];
    });
    return { id, ...Object.fromEntries(values) };
  });
  return toCsv(data, keys);
}
export function fromCsv(d: Definition, raw: string): Row[] {
  const { headers, rows } = sheet(raw);
  const cols = inputs(d);
  const expected = ["id", ...cols.map((c) => c.id), ...(usesProof(d) ? ["receipt"] : [])];
  if (!headers.includes("id") || headers.some((k) => !expected.includes(k)))
    throw new OpError("Use id and input keys from the template. Remove other columns.");
  const parsed = rows.map((values, i) => {
    const read = (key: string) => values[headers.indexOf(key)] ?? "";
    const id = read("id").trim();
    const operationId = read("receipt").trim();
    const inputs = cols.flatMap((col) => {
      const value = read(col.id);
      if (!value) return [];
      const isBool = col.valueType === "BOOLEAN";
      const v = {
        column: col.id,
        type: col.valueType,
        value: isBool && /^(true|false)$/i.test(value.trim()) ? value.trim().toLowerCase() === "true" : value,
      };
      try {
        literal(v);
      } catch {
        throw new OpError("Check " + col.label + " on line " + (i + 2) + ".");
      }
      return [v];
    });
    return { id, ...(operationId && { operationId }), ...(inputs.length && { inputs }) };
  });
  const result = rowList.safeParse(parsed);
  if (!result.success || new Set(parsed.map((x) => x.id)).size !== parsed.length)
    throw new OpError("Use 1 to 50 distinct CRM IDs and check any receipt IDs.");
  return result.data;
}
export const changeInput = (r: Row, col: Extract<Column, { kind: "input" }>, raw: string): Row => {
  const inputs = (r.inputs ?? []).filter((x) => x.column !== col.id);
  if (raw !== "")
    inputs.push({
      column: col.id,
      type: col.valueType,
      value: col.valueType === "BOOLEAN" ? raw === "true" : raw,
    });
  return { ...r, inputs };
};
export function reconcileRows(d: Definition, rows: Row[]) {
  const types = new Map(inputs(d).map((c) => [c.id, c.valueType]));
  const hasEvidence = usesProof(d);
  return rows.map((r) => ({
    id: r.id,
    ...(hasEvidence && r.operationId && { operationId: r.operationId }),
    ...(r.inputs && { inputs: r.inputs.filter((v) => types.get(v.column) === v.type) }),
  }));
}
