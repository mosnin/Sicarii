import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";
import { definition, op, type Definition } from "@/lib/sales/workbook/contract";
import { compile, compute, type Cell } from "@/lib/sales/workbook/formula";
import { operations, starters } from "@/lib/sales/workbook/templates";
import {
  inputs,
  fromCsv,
  template,
  results,
  reconcileRows,
  changeInput,
} from "@/lib/sales/workbook/exchange";

const first = randomUUID(),
  second = randomUUID(),
  receipt = randomUUID();
const sample = (key: string) => starters("contact").find((t) => t.key === key)!.definition;
const custom: Definition = {
  ...sample("blank"),
  columns: [
    { kind: "input", id: "note", label: "Note", valueType: "TEXT" },
    { kind: "input", id: "amount", label: "Net", valueType: "NUMBER" },
    { kind: "input", id: "match", label: "Match", valueType: "BOOLEAN" },
    { kind: "enrichment", id: "title", label: "Title", attribute: "jobTitle", freshForMinutes: 120 },
  ],
};
function run(key: string, values: Record<string, string>) {
  const plan = compile(definition.parse(sample(key)), new Map());
  return Object.fromEntries(
    compute(plan, (c): Cell => (c.id in values ? { value: values[c.id] } : { issue: "blank" })),
  );
}
describe("Workbook starters", () => {
  it("keeps the catalog executable for contacts and companies", () => {
    expect(new Set(Object.keys(operations))).toEqual(new Set(op.options));
    for (const kind of ["contact", "company"] as const) {
      const examples = starters(kind);
      expect(new Set(examples.map((t) => t.key)).size).toBe(examples.length);
      for (const starter of examples) {
        const d = definition.parse(starter.definition);
        expect(d.maxCostMicros).toBe(0);
        expect(d.kind).toBe(kind);
        expect(compile(d, new Map()).order.length).toBe(d.columns.length);
      }
    }
  });
  it("refuses percentage points passed as probabilities and impossible conversion counts", () => {
    for (const probability of ["1.000000000001", "25", "-0.000000000001"]) {
      expect(run("forecast", { amount: "25", probability }).weighted).toEqual({ issue: "bad_probability" });
    }
    expect(run("forecast", { amount: "-10.50", probability: "0.25" }).weighted).toEqual({ value: "-2.625" });
    expect(run("forecast", { amount: "25", probability: "0" }).weighted).toEqual({ value: "0" });
    expect(run("forecast", { amount: "25", probability: "1" }).weighted).toEqual({ value: "25" });
    for (const positive of ["9", "2.5", "-1"]) {
      const r = run("replies", { positive, trials: "8" });
      for (const k of ["lower", "estimate", "rate"]) expect(r[k]).toEqual({ issue: "bad_counts" });
    }
    const zero = run("replies", { positive: "0", trials: "0" });
    expect(zero.rate).toEqual({ issue: "no_trials" });
    expect(zero.lower).toEqual({ issue: "no_trials" });
    expect(zero.estimate).toEqual({ value: "0.5" });
    expect(run("replies", { positive: "1", trials: "3" }).rate).toEqual({ value: "0.333333333333" });
    expect(run("velocity", { first: "2024-02-28", second: "2024-03-01" }).days).toEqual({ value: "2" });
  });
});
describe("Workbook files", () => {
  it("preserves text, decimal precision, false, receipt identity and blanks across a template round trip", () => {
    const csv =
      "id,match,amount,note,receipt\r\n" +
      first +
      ', FALSE ,-99999999999999999999.000000000001,"Vela, ""Ltd""",' +
      receipt +
      "\r\n" +
      second +
      ",,,,\r\n";
    const rows = fromCsv(custom, csv);
    expect(rows).toEqual([
      {
        id: first,
        operationId: receipt,
        inputs: [
          { column: "note", type: "TEXT", value: 'Vela, "Ltd"' },
          { column: "amount", type: "NUMBER", value: "-99999999999999999999.000000000001" },
          { column: "match", type: "BOOLEAN", value: false },
        ],
      },
      { id: second },
    ]);
    expect(fromCsv(custom, template(custom, rows))).toEqual(rows);
    const cleared = changeInput(rows[0], inputs(custom)[2], "");
    expect(cleared.inputs).toHaveLength(2);
    expect(changeInput(cleared, inputs(custom)[2], "true").inputs?.at(-1)?.value).toBe(true);
    expect(reconcileRows(sample("forecast"), rows)[0]).toEqual({ id: first, inputs: [rows[0].inputs![1]] });
  });
  it("rejects malformed files, unknown columns and indistinguishable or incomplete IDs", () => {
    for (const bad of [
      "id\nabc",
      "id\n" + first + "\n" + first,
      "id,id\n" + first + "," + second,
      "id,receipt\n" + first + ",other",
      "id,match\n" + first + ",Yes",
      "note\nExample",
      "id,other\n" + first + ",1",
      "id,amount\n" + first + ",=2+2",
      "id,amount\n" + first + ",2e30",
      "id,amount\n" + first,
      "id\n" + Array.from({ length: 51 }, () => randomUUID()).join("\n"),
    ])
      expect(() => fromCsv(custom, bad)).toThrow();
  });
  it("quotes spreadsheet instructions, keeps negative amounts numeric and exports only the selected columns in the visible order", () => {
    for (const s of ["=1+1", " -1", "@name", "＋42", "\tcmd"]) {
      expect(
        template(custom, [{ id: first, inputs: [{ column: "note", type: "TEXT", value: s }] }]),
      ).toContain("'" + s);
    }
    const table: Parameters<typeof results>[0] = {
      columns: [
        { id: "note", label: "Note", type: "TEXT" },
        { id: "match", label: "Match", type: "BOOLEAN" },
        { id: "amount", label: "Amount", type: "NUMBER" },
      ],
      rows: [
        { id: first, values: ["=1+1", "true", "-23.5"] },
        { id: second, values: [null, "false", null], issues: [{ column: "note", issue: "blank" }] },
      ],
    };
    expect(results(table, [second, first], ["note", "amount"])).toBe(
      "id,note,note.issue,amount,amount.issue\r\n" + second + ",,blank,,\r\n" + first + ",'=1+1,,-23.5,\r\n",
    );
    expect(() => results(table, [randomUUID()], ["note"])).toThrow();
  });
});
