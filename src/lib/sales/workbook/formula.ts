import { OpError } from "@/lib/op-error";
import { coreColumns, coreTypes, inputText, maxRefs, type Ref, type CatalogItem } from "../records/contract";
import { normalize } from "../records/normalize";
import { calculate, numbers, units, ArithmeticIssue } from "./math";
import {
  attributesByKind,
  type Column,
  type Definition,
  type Input,
  type Scalar,
  type Op,
  type Expression,
} from "./contract";
export type Catalog = Map<string, CatalogItem>;
export const reasons = {
  blank: "Missing input",
  invalid: "Invalid value",
  overflow: "Outside the numeric range",
  zero_divisor: "Division by zero",
  bad_counts: "Use whole counts with successes between zero and total",
  no_trials: "No observations",
  bad_probability: "Use a probability from 0 to 1",
  no_receipt: "Choose a Treg result",
  expired: "Expired result",
  unavailable: "Result unavailable",
  identity: "Could not verify identity",
  suppressed: "Suppressed",
  ambiguous: "Identity needs review",
} as const;
export type Issue = keyof typeof reasons;
export type Cell = { value: string; issue?: never } | { issue: Issue; value?: never };
export type Plan = {
  order: Column[];
  types: Map<string, Scalar>;
  parents: Map<string, string[]>;
  targets: Map<string, CatalogItem>;
  enriched: Set<string>;
};
const arity: Record<Op, readonly [number, number]> = {
  add: [2, 6],
  subtract: [2, 2],
  multiply: [2, 6],
  divide: [2, 2],
  minimum: [2, 6],
  maximum: [2, 6],
  average: [2, 6],
  observedRate: [2, 2],
  expectedValue: [2, 2],
  wilsonLower: [2, 2],
  jeffreysMean: [2, 2],
  if: [3, 3],
  coalesce: [2, 6],
  empty: [1, 1],
  equal: [2, 2],
  greater: [2, 2],
  less: [2, 2],
  and: [2, 6],
  or: [2, 6],
  not: [1, 1],
  uppercase: [1, 1],
  lowercase: [1, 1],
  trim: [1, 1],
  concat: [2, 6],
  contains: [2, 2],
  daysBetween: [2, 2],
};
export const countArgs = (op: Op) => arity[op];
export function literal(v: Input) {
  return normalize({ valueType: v.type, options: [] }, v);
}
const numeric = (op: Op): op is (typeof numbers)[number] => numbers.some((n) => op === n);
export function infer(op: Op, args: Scalar[]): Scalar {
  const [lo, hi] = arity[op];
  if (args.length < lo || args.length > hi)
    throw new OpError("Provide " + (lo === hi ? lo : lo + " to " + hi) + " arguments for " + op + ".");
  const [a, b, c] = args;
  const all = (t: Scalar) => args.every((x) => x === t);
  if (numeric(op)) {
    if (all("NUMBER")) return "NUMBER";
  } else
    switch (op) {
      case "if":
        if (a === "BOOLEAN" && b === c) return b;
        break;
      case "coalesce":
        if (all(a)) return a;
        break;
      case "empty":
        return "BOOLEAN";
      case "equal":
        if (a === b) return "BOOLEAN";
        break;
      case "greater":
      case "less":
        if (a === b && (a === "NUMBER" || a === "DATE" || a === "DATETIME")) return "BOOLEAN";
        break;
      case "and":
      case "or":
      case "not":
        if (all("BOOLEAN")) return "BOOLEAN";
        break;
      case "uppercase":
      case "lowercase":
      case "trim":
      case "concat":
        if (all("TEXT")) return "TEXT";
        break;
      case "contains":
        if (all("TEXT")) return "BOOLEAN";
        break;
      case "daysBetween":
        if (all("DATE")) return "NUMBER";
        break;
    }
  throw new OpError("Check the types in " + op + " (" + args.join(", ") + ").");
}
export function references(d: Definition) {
  const refs = new Map<string, number>();
  const pin = (ref: Ref) => {
    const prior = refs.get(ref.fieldId);
    if (prior && prior !== ref.definitionRevision) throw new OpError("Use one revision per field.");
    refs.set(ref.fieldId, ref.definitionRevision);
  };
  for (const col of d.columns) {
    if (col.kind === "crm" && col.field.kind === "custom") pin(col.field);
    if (col.target) pin(col.target);
  }
  if (refs.size > maxRefs) throw new OpError("Use up to eight custom fields per workbook.");
  return refs;
}
const parents = (col: Column) =>
  col.kind === "formula"
    ? Array.from(new Set(col.expression.args.flatMap((arg) => (arg.op === "ref" ? [arg.column] : []))))
    : col.kind === "enrichment"
      ? (col.dependsOn ?? [])
      : [];
export function compile(d: Definition, catalog: Catalog): Plan {
  for (const [id, revision] of references(d)) {
    const f = catalog.get(id);
    if (!f || f.archived || f.recordKind !== d.kind || f.revision !== revision)
      throw new OpError("A custom field changed. Review the workbook.", 409);
  }
  const cols = new Map(d.columns.map((c) => [c.id, c]));
  if (cols.size !== d.columns.length) throw new OpError("Give each column a distinct key.");
  const graph = new Map(d.columns.map((c) => [c.id, parents(c)]));
  const visiting = new Set<string>(),
    enriched = new Set<string>(),
    sources = new Set<string>(),
    destinations = new Set<string>();
  const order: Column[] = [],
    types = new Map<string, Scalar>(),
    targets = new Map<string, CatalogItem>();
  function visit(id: string) {
    if (types.has(id)) return;
    const col = cols.get(id);
    if (!col) throw new OpError("Unknown column " + id + ".");
    if (visiting.has(id)) throw new OpError("Circular dependency at " + id + ".");
    visiting.add(id);
    const deps = graph.get(id)!;
    if (deps.length !== new Set(deps).size)
      throw new OpError("Remove duplicate prerequisites for " + id + ".");
    for (const key of deps) visit(key);
    let type: Scalar;
    if (col.kind === "crm") {
      const f = col.field;
      if (f.kind === "core") {
        if (!coreColumns[d.kind].includes(f.field)) throw new OpError("Choose a field for this record type.");
        type = coreTypes[f.field];
      } else {
        const t = catalog.get(f.fieldId)!.valueType;
        type = t === "SINGLE_SELECT" ? "TEXT" : t;
        sources.add(f.fieldId);
      }
    } else if (col.kind === "input") type = col.valueType;
    else if (col.kind === "enrichment") {
      if (!attributesByKind[d.kind].includes(col.attribute))
        throw new OpError("Choose a Treg attribute for this record type.");
      type = col.attribute === "employees" ? "NUMBER" : "TEXT";
      enriched.add(id);
    } else {
      try {
        type = infer(
          col.expression.op,
          col.expression.args.map((arg) => {
            if (arg.op === "ref") return types.get(arg.column)!;
            literal(arg);
            return arg.type;
          }),
        );
      } catch (err) {
        if (err instanceof OpError) throw new OpError(id + ". " + err.message);
        throw err;
      }
      if (deps.some((p) => enriched.has(p))) enriched.add(id);
    }
    if (col.target) {
      const f = catalog.get(col.target.fieldId)!;
      if (destinations.has(f.fieldId)) throw new OpError("Choose a different destination per column.");
      if (f.valueType !== type) throw new OpError("Select a " + type + " destination for " + id + ".");
      destinations.add(f.fieldId);
      targets.set(id, f);
    }
    types.set(id, type);
    order.push(col);
    visiting.delete(id);
  }
  for (const k of cols.keys()) visit(k);
  for (const target of destinations)
    if (sources.has(target))
      throw new OpError("A result cannot replace its source field. Choose a different field.");
  return { order, types, parents: graph, targets, enriched };
}
export function resolveFormula(exp: Expression, cells: Map<string, Cell>, types: Map<string, Scalar>): Cell {
  const { op, args } = exp;
  const inputs = args.map((a) => (a.op === "literal" ? { value: literal(a) } : cells.get(a.column)!));
  const flag = (v: boolean) => ({ value: String(v) });
  if (op === "if") {
    const guard = inputs[0];
    return guard.issue ? guard : inputs[guard.value === "true" ? 1 : 2];
  }
  if (op === "coalesce") return inputs.find((x) => x.issue !== "blank") ?? { issue: "blank" };
  if (op === "empty" && inputs[0].issue === "blank") return flag(true);
  const error = inputs.find((c) => c.issue && c.issue !== "blank") ?? inputs.find((c) => c.issue);
  if (error) return error;
  const v = inputs.map((x) => x.value!);
  const [a, b] = v;
  if (numeric(op)) {
    try {
      return { value: calculate(op, v) };
    } catch (e) {
      if (e instanceof ArithmeticIssue) return { issue: e.code };
      throw e;
    }
  }
  const text = (value: string): Cell =>
    inputText.safeParse(value).success ? { value } : { issue: "overflow" };
  switch (op) {
    case "empty":
      return flag(false);
    case "equal":
      return flag(a === b);
    case "greater":
    case "less": {
      const number = (args[0].op === "ref" ? types.get(args[0].column) : args[0].type) === "NUMBER";
      const less = number ? units(a) < units(b) : a < b;
      return flag(op === "less" ? less : !less && a !== b);
    }
    case "contains":
      return flag(a.includes(b));
    case "and":
      return flag(v.every((s) => s === "true"));
    case "or":
      return flag(v.some((s) => s === "true"));
    case "not":
      return flag(a !== "true");
    case "uppercase":
      return text(a.toUpperCase());
    case "lowercase":
      return text(a.toLowerCase());
    case "concat":
      return text(v.join(""));
    case "trim":
      return text(a.trim());
    case "daysBetween":
      return { value: String((Date.parse(b) - Date.parse(a)) / 86400000) };
  }
}
export function compute(plan: Plan, get: (col: Exclude<Column, { kind: "formula" }>) => Cell) {
  const cells = new Map<string, Cell>();
  for (const col of plan.order) {
    if (col.kind === "formula") cells.set(col.id, resolveFormula(col.expression, cells, plan.types));
    else {
      const blocked = plan.parents
        .get(col.id)
        ?.map((id) => cells.get(id)!)
        .find((c) => c.issue);
      cells.set(col.id, blocked ?? get(col));
    }
  }
  return cells;
}
