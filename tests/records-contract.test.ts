import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { checkDefinition, day, instant, decimal, normalize } from "@/lib/sales/records/normalize";
import { sheet, exportPage, csvSafe, importedValue } from "@/lib/sales/records/file";
import { references, filterValue } from "@/lib/sales/records/rules";
import {
  type CatalogItem,
  type Definition,
  type ValueType,
  type Selector,
} from "@/lib/sales/records/contract";

const id = randomUUID(),
  choice = randomUUID(),
  other = randomUUID();
const field: CatalogItem = {
  fieldId: id,
  key: "stage_detail",
  recordKind: "contact",
  label: "Stage detail",
  description: null,
  valueType: "SINGLE_SELECT",
  revision: 3,
  archived: false,
  options: [
    { id: choice, label: "Holding", rank: 0, archived: false },
    { id: other, label: "Lost", rank: 1, archived: true },
  ],
};
const q: Definition = { schemaVersion: 2, kind: "contact" };
const ref = { kind: "custom" as const, fieldId: id, definitionRevision: 3 };
const normalized = (type: ValueType, value: string | boolean) =>
  normalize({ ...field, valueType: type }, { type, value });
describe("Typed CRM values", () => {
  it("preserves every significant decimal digit and canonicalizes zero", () => {
    expect(decimal("-0000.000000")).toBe("0");
    expect(decimal("-0100.0250")).toBe("-100.025");
    expect(decimal("9007199254740993.000000000001")).toBe("9007199254740993.000000000001");
    expect(decimal("-99999999999999999999.999999999999")).toBe("-99999999999999999999.999999999999");
    for (const v of [
      ".04",
      "1.",
      "1e-6",
      "+19",
      "1,222",
      "1.1234567890123",
      "123456789012345678901",
      "Infinity",
      "NaN",
    ])
      expect(() => decimal(v)).toThrow();
  });
  it("distinguishes valid leap centuries and admits milliseconds with an explicit offset", () => {
    expect(day("2000-02-29")).toBe("2000-02-29");
    expect(instant("2024-03-01T00:00:01.234+13:00")).toBe("2024-02-29T11:00:01.234Z");
    for (const d of ["0000-01-01", "1900-02-29", "2023-02-29", "2024-04-31", "2026-09-00", "11/01/2022"])
      expect(() => day(d)).toThrow();
    for (const d of [
      "2024-01-01T24:00Z",
      "2024-02-29T12:15",
      "2024-02-29T02:12:59.3333Z",
      "2024-02-29T02:12+14:01",
      "0001-01-01T01:12+14:00",
    ])
      expect(() => instant(d)).toThrow();
  });
  it("keeps false and empty text distinct from blank", () => {
    expect(normalized("TEXT", "")).toBe("");
    expect(normalized("TEXT", "  Note\nNext  ")).toBe("  Note\nNext  ");
    expect(normalized("BOOLEAN", false)).toBe("false");
    expect(() => normalized("BOOLEAN", "true")).toThrow();
    expect(() => normalized("TEXT", "\u0000")).toThrow();
    expect(() => normalized("TEXT", "\ud800")).toThrow();
    expect(() => normalized("TEXT", "x".repeat(2001))).toThrow();
    expect(normalized("URL", "https://FIRM.test/a")).toBe("https://firm.test/a");
    for (const url of [
      "file:///a",
      "mailto:a@b.test",
      "https://user:pass@firm.test",
      "/abc",
      "https://example.test/a b",
    ])
      expect(() => normalized("URL", url)).toThrow();
  });
  it("requires archived options to remain visible but unwritable", () => {
    expect(() => checkDefinition(field)).not.toThrow();
    expect(importedValue(field, "Holding")).toBe(choice);
    expect(importedValue(field, choice)).toBe(choice);
    expect(() => importedValue(field, "Lost")).toThrow();
    expect(() => normalized("SINGLE_SELECT", other)).toThrow();
    expect(() => checkDefinition({ ...field, options: field.options.slice(0, 1) }, field)).toThrow(/Archive/);
    expect(() => checkDefinition({ ...field, key: "consent" })).toThrow();
    expect(() =>
      checkDefinition({ ...field, options: [field.options[0], { ...field.options[1], label: "holding" }] }),
    ).toThrow();
  });
});
describe("Record selectors", () => {
  it("bounds joins and uses exactly one definition per field", () => {
    expect(() => references(q, ["name", "name"])).toThrow();
    expect(() => references(q, ["domain"])).toThrow();
    expect(() =>
      references(
        q,
        Array.from({ length: 9 }, () => ({ ...ref, fieldId: randomUUID() })),
      ),
    ).toThrow();
    expect(() =>
      references({ ...q, sort: { direction: "asc", field: { ...ref, definitionRevision: 2 } } }, [ref]),
    ).toThrow();
    expect(references({ ...q, filters: [{ field: ref, op: "present" }] }, [ref]).size).toBe(1);
  });
  it("admits an archived option as a read filter and refuses ambiguous comparisons", () => {
    const fields = new Map([[id, field]]);
    const s: Selector = { kind: "core", field: "fitScore" };
    expect(filterValue({ field: ref, op: "eq", value: other }, fields)).toBe(other);
    expect(() => filterValue({ field: ref, op: "contains", value: choice }, fields)).toThrow();
    expect(() => filterValue({ field: s, op: "lt" }, fields)).toThrow();
    expect(() => filterValue({ field: s, op: "present", value: "0" }, fields)).toThrow();
  });
});
describe("Strict CSV preview", () => {
  it("accepts a BOM, embedded quotes and multiline notes", () => {
    expect(sheet('\uFEFFid,notes\r\nabc,"a,b\r\n""z"""\n')).toEqual({
      headers: ["id", "notes"],
      rows: [["abc", 'a,b\r\n"z"']],
    });
  });
  it("rejects truncated, ambiguous, malformed and oversized files before reading data", () => {
    for (const csv of [
      "id,ID\n1,2",
      "id,other\n1",
      'id\n"a',
      'id\na"',
      'id\n"val"x',
      "id\nx,y",
      "id\n",
      "id\n\u0000",
      "id\n" + "a\n".repeat(201),
      "id\n" + "é".repeat(262144),
    ])
      expect(() => sheet(csv)).toThrow();
  });
  it("exports the exact target, field key, stable option ID and revision", () => {
    const r = randomUUID();
    const csv = exportPage(
      ["name", ref],
      [{ id: r, cells: ["=A1", [choice, 4, 2]] }],
      new Map([[id, field]]),
    );
    expect(sheet(csv)).toEqual({
      headers: ["id", "name", "stage_detail", "stage_detail__revision"],
      rows: [[r, "'=A1", choice, "4"]],
    });
    for (const value of ["@account", "  -20", "＝A2", "\tHello", "\r+1", "+1234"])
      expect(csvSafe(value)).toBe("'" + value);
    expect(() => exportPage([ref], [], new Map([[id, { ...field, revision: 4 }]]))).toThrow();
  });
});
