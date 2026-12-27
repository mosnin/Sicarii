import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { definition, type Arg, type Column, type Definition, type Op } from "@/lib/sales/workbook/contract";
import { compile, compute, type Cell } from "@/lib/sales/workbook/formula";
import { calculate, units, render, nearest, type numbers } from "@/lib/sales/workbook/math";
import { randomUUID } from "node:crypto";

const ref = (column: string): Arg => ({ op: "ref", column });
const number = (value: string): Arg => ({ op: "literal", type: "NUMBER", value });
const text = (value: string): Arg => ({ op: "literal", type: "TEXT", value });
const formula = (id: string, op: Op, ...args: Arg[]): Column => ({
  id,
  label: id,
  kind: "formula",
  expression: { op, args },
});
const input: Column = { kind: "input", id: "amount", label: "Deal size", valueType: "NUMBER" };
const d = (...cols: Column[]): Definition => ({
  schemaVersion: 1,
  kind: "company",
  maxCostMicros: 0,
  columns: cols,
});
const plan = (...cols: Column[]) => compile(definition.parse(d(...cols)), new Map());
const evals = (v: Cell, ...cols: Column[]) => Object.fromEntries(compute(plan(...cols, input), () => v));
describe("Research workbook formulas", () => {
  it("sorts a DAG independently of the display order and evaluates shared ancestors once", () => {
    const p = plan(
      formula("two", "add", ref("net"), ref("net")),
      formula("net", "subtract", ref("amount"), number("0.02")),
      input,
    );
    expect(p.order.map((c) => c.id)).toEqual(["amount", "net", "two"]);
    let n = 0;
    const result = compute(p, () => {
      n++;
      return { value: "9007199254740993.03" };
    });
    expect(result.get("two")).toEqual({ value: "18014398509481986.02" });
    expect(n).toBe(1);
  });
  it("refuses duplicate or unknown references, cycles and mismatched operands before calculation", () => {
    expect(() => plan(input, input)).toThrow(/distinct key/);
    expect(() => plan(formula("bad", "uppercase", ref("missing")))).toThrow(/Unknown/);
    expect(() => plan(formula("x", "uppercase", ref("y")), formula("y", "lowercase", ref("x")))).toThrow(
      /Circular/,
    );
    expect(() => plan(formula("x", "add", number("1")))).toThrow(/arguments/);
    expect(() => plan(formula("x", "if", number("1"), text("yes"), text("no")))).toThrow(/types/);
    expect(() => plan(formula("x", "divide", number("1"), text("1")))).toThrow(/types/);
    expect(() => plan(formula("x", "add", number("1e2"), number("1")))).toThrow();
    expect(() =>
      plan({ id: "contact", label: "Company", kind: "crm", field: { kind: "core", field: "company" } }),
    ).toThrow();
    for (const id of ["__proto__", "constructor", "prototype", "receipt", "id", "A"]) {
      expect(definition.safeParse(d({ ...input, id })).success).toBe(false);
    }
    expect(definition.safeParse({ ...d(input), hidden: true }).success).toBe(false);
  });
  it("rejects recursive expressions, oversized sheets and executable input", () => {
    expect(
      definition.safeParse(
        d({
          kind: "formula",
          id: "x",
          label: "No",
          expression: { op: "eval", args: [text("1+1")] },
        } as unknown as Column),
      ).success,
    ).toBe(false);
    expect(
      definition.safeParse(d(formula("x", "add", number("1"), { op: "add", args: [] } as unknown as Arg)))
        .success,
    ).toBe(false);
    expect(definition.safeParse(d(...Array(25).fill(input))).success).toBe(false);
    expect(definition.safeParse(d(formula("x", "add", ...Array(7).fill(number("1"))))).success).toBe(false);
  });
  it("does not turn errors or suppressed evidence into zero or blank", () => {
    const cols = [
      formula("flag", "empty", ref("amount")),
      formula("safe", "coalesce", ref("amount"), number("0")),
      formula("division", "divide", number("1"), ref("safe")),
    ];
    expect(evals({ issue: "blank" }, ...cols)).toMatchObject({
      safe: { value: "0" },
      flag: { value: "true" },
      division: { issue: "zero_divisor" },
    });
    for (const issue of ["invalid", "suppressed", "expired", "identity"] as const) {
      expect(evals({ issue }, ...cols)).toMatchObject({
        safe: { issue },
        flag: { issue },
        division: { issue },
      });
    }
    expect(evals({ value: "0" }, ...cols)).toMatchObject({ safe: { value: "0" }, flag: { value: "false" } });
  });
  it("uses canonical UTC dates and exact ordered comparisons", () => {
    const r = evals(
      { value: "9007199254740993" },
      formula("bigger", "greater", ref("amount"), number("9007199254740992")),
      formula("result", "if", ref("bigger"), text(" Eligible "), text("Under")),
      formula("tag", "trim", ref("result")),
      formula("flag", "contains", ref("tag"), text("Elig")),
      formula("label", "uppercase", ref("tag")),
      formula("tags", "concat", ref("tag"), ref("label")),
      formula(
        "days",
        "daysBetween",
        { op: "literal", type: "DATE", value: "2028-02-28" },
        { op: "literal", type: "DATE", value: "2028-03-01" },
      ),
    );
    expect(r).toMatchObject({
      bigger: { value: "true" },
      tag: { value: "Eligible" },
      flag: { value: "true" },
      days: { value: "2" },
      tags: { value: "EligibleELIGIBLE" },
    });
  });
  it("checks stale destination revisions, repeated targets and implicit feedback", () => {
    const id = randomUUID(),
      target = { fieldId: id, definitionRevision: 1 };
    const f = {
      ...target,
      revision: 1,
      recordKind: "company" as const,
      valueType: "NUMBER" as const,
      key: "value",
      archived: false,
      description: null,
      options: [],
      label: "Value",
    };
    const catalog = new Map([[id, f]]);
    const first = { ...input, target };
    expect(() => compile(d(first, { ...first, id: "again" }), catalog)).toThrow(/different destination/);
    expect(() =>
      compile(
        d(first, { kind: "crm", id: "source", label: "Source", field: { kind: "custom", ...target } }),
        catalog,
      ),
    ).toThrow(/replace its source/);
    expect(() => compile(d({ ...first, target: { ...target, definitionRevision: 2 } }), catalog)).toThrow(
      /changed/,
    );
  });
  it("handles conditional dependencies and rejects cross-type receipt requests", () => {
    const lookup: Column = {
      kind: "enrichment",
      attribute: "employees",
      freshForMinutes: 60,
      id: "size",
      label: "Team size",
      dependsOn: ["amount"],
    };
    const lookupPlan = plan(lookup, formula("guess", "add", ref("size"), number("1")), input);
    const calls: string[] = [];
    expect(
      compute(lookupPlan, (c) => {
        calls.push(c.id);
        return { issue: "blank" };
      }).get("guess"),
    ).toEqual({ issue: "blank" });
    expect(calls).toEqual(["amount"]);
    expect(() => plan({ ...lookup, attribute: "workEmail" }, input)).toThrow(/Treg/);
    expect(() =>
      plan({ ...lookup, dependsOn: ["guess"] }, formula("guess", "add", ref("size"), number("1"))),
    ).toThrow(/Circular/);
  });
});
describe("Exact research calculations", () => {
  it("matches ties to even across signs and rounds multi-factor products once", () => {
    for (const sign of [BigInt(1), -BigInt(1)]) {
      expect(nearest(sign, BigInt(2))).toBe(BigInt(0));
      expect(nearest(BigInt(3) * sign, BigInt(2))).toBe(BigInt(2) * sign);
      expect(nearest(BigInt(5) * sign, BigInt(2))).toBe(BigInt(2) * sign);
      expect(nearest(-BigInt(7) * sign, -BigInt(2))).toBe(BigInt(4) * sign);
    }
    expect(calculate("multiply", ["0.000000000001", "0.5", "2"])).toBe("0.000000000001");
    expect(calculate("divide", ["2", "3"])).toBe("0.666666666667");
    expect(calculate("average", ["99999999999999999999", "99999999999999999999"])).toBe(
      "99999999999999999999",
    );
    expect(() => calculate("add", ["99999999999999999999", "1"])).toThrow(/overflow/);
    expect(render(units("-000.000"))).toBe("0");
  });
  it("keeps the Wilson bound conservative, including perfect and sparse outcomes", () => {
    expect(calculate("wilsonLower", ["1", "1"])).toBe("0.206543291473");
    expect(calculate("wilsonLower", ["3", "10"])).toBe("0.107789287486");
    expect(calculate("wilsonLower", ["0", "10"])).toBe("0");
    expect(calculate("wilsonLower", ["10000000000000000000", "10000000000000000000"])).toBe("0.999999999999");
    expect(calculate("jeffreysMean", ["0", "0"])).toBe("0.5");
    expect(calculate("jeffreysMean", ["1", "1"])).toBe("0.75");
    expect(() => calculate("wilsonLower", ["0", "0"])).toThrow(/no_trials/);
    for (const pair of [
      ["0.5", "1"],
      ["2", "1"],
      ["-1", "1"],
      ["0", "1.5"],
    ])
      expect(() => calculate("jeffreysMean", pair)).toThrow(/bad_counts/);
  });
  it.skipIf(process.env.SCALAR_WORKBOOK_ORACLE !== "1")(
    "matches the high precision independent Decimal oracle",
    () => {
      const r = spawnSync("python3", ["scripts/workbook-oracle.py"], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      expect(r.status).toBe(0);
      const lines = r.stdout.trim().split("\n");
      expect(lines).toHaveLength(49152);
      for (const line of lines) {
        const [name, args, want] = JSON.parse(line) as [(typeof numbers)[number], string[], string];
        let actual;
        try {
          actual = calculate(name, args);
        } catch (err) {
          if (!(err instanceof Error)) throw err;
          actual = err.message;
        }
        if (actual !== want) throw new Error("Mismatch on " + line);
      }
    },
    30000,
  );
});
