import { z } from "zod";
import { OpError } from "@/lib/op-error";
import { parseCsv } from "@/lib/prospecting/csv-parse";
import { toCsv } from "@/lib/csv";
import { kind, reference, requestKey, maxRefs, cleanLine, type CatalogItem, type Column } from "./contract";
import { normalize } from "./normalize";
import type { Row } from "./query";

const name = cleanLine(100);
const mapped = reference.extend({
  sourceColumn: name,
  blank: z.literal("SKIP"),
  clearMarker: z.literal("REMOVE").optional(),
  expectedRevisionColumn: name.optional(),
});
export const maxBytes = 512 * 1024;
export const mapping = z.strictObject({
  schemaVersion: z.literal(1),
  recordIdColumn: name,
  columns: z.array(mapped).min(1).max(maxRefs),
});
export const previewFile = z.strictObject({ kind, csv: z.string().min(1).max(maxBytes), mapping });
export const applyFile = previewFile.extend({
  requestKey,
  previewDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type Import = z.infer<typeof previewFile>;
const unsafe = /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u;
export const csvSafe = (s: string) => (unsafe.test(s) ? "'" + s : s);

export function sheet(csv: string) {
  if (new TextEncoder().encode(csv).byteLength > maxBytes || /[\p{Cs}]/u.test(csv) || csv.includes("\u0000"))
    throw new OpError("Choose a UTF-8 CSV up to 512 KB.", 413);
  let rows: string[][];
  try {
    rows = parseCsv(csv, ",", { columns: 40, rows: 201 });
  } catch {
    throw new OpError("Check CSV quotes, the 200 row limit and the 40 column limit.");
  }
  const headers = rows.shift()?.map((h) => h.trim());
  if (
    !headers?.length ||
    !rows.length ||
    headers.some((h) => !name.safeParse(h).success) ||
    new Set(headers.map((h) => h.normalize("NFKC").toLowerCase())).size !== headers.length
  )
    throw new OpError("Provide one header row with distinct names and at least one data row.");
  if (rows.some((r) => r.length !== headers.length))
    throw new OpError("All rows must have the same number of cells as the header.");
  return { headers, rows };
}
export function importedValue(f: CatalogItem, v: string) {
  if (f.valueType === "SINGLE_SELECT") {
    const opt = f.options.filter((o) => !o.archived && (o.id === v.trim() || o.label === v.trim()));
    if (opt.length !== 1) throw new OpError("Use an exact current option ID or label.");
    return opt[0].id;
  }
  if (f.valueType === "BOOLEAN") {
    const s = v.trim().toLowerCase();
    if (s !== "true" && s !== "false") throw new OpError("Use true or false.");
    return s;
  }
  return normalize(f, { type: f.valueType, value: v });
}

export function exportPage(columns: Column[], rows: Row[], fields: Map<string, CatalogItem>) {
  const headers = ["id"];
  for (const col of columns) {
    if (typeof col === "string") headers.push(col);
    else {
      const f = fields.get(col.fieldId);
      if (!f || f.revision !== col.definitionRevision)
        throw new OpError("Refresh changed columns before export.", 409);
      headers.push(f.key, f.key + "__revision");
    }
  }
  if (new Set(headers).size !== headers.length)
    throw new OpError("Duplicate export labels. Change the selected columns.");
  const data = rows.map((row) => {
    const body: Record<string, string> = { id: row.id };
    columns.forEach((col, i) => {
      const cell = row.cells[i];
      if (typeof col === "string" && !Array.isArray(cell)) body[col] = csvSafe(cell ?? "");
      else if (typeof col !== "string" && Array.isArray(cell)) {
        const f = fields.get(col.fieldId)!;
        body[f.key] = f.valueType === "NUMBER" ? (cell[0] ?? "") : csvSafe(cell[0] ?? "");
        body[f.key + "__revision"] = String(cell[1]);
      } else throw new OpError("Refresh the page before exporting.");
    });
    return body;
  });
  return toCsv(data, headers);
}
