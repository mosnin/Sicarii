import { OpError } from "@/lib/op-error";
import {
  coreColumns,
  coreTypes,
  keyOf,
  selectorOf,
  supported,
  type Selector,
  type Definition,
  type CatalogItem,
  type Column,
  type Kind,
  type Filter,
  type ValueType,
} from "./contract";
import { normalize } from "./normalize";
import { pin } from "./values";
import { resolve } from "./fields";
import type { Tx } from "./access";

export function references(q: Definition, columns: Column[]) {
  const refs = new Map<string, number>();
  const selected = new Set<string>();
  function collect(s: Selector) {
    if (s.kind === "custom") pin(refs, s);
    else if (!coreColumns[q.kind].includes(s.field))
      throw new OpError("A column does not belong to this record type.");
  }
  for (const col of columns) {
    const s = selectorOf(col),
      key = keyOf(s);
    if (selected.has(key)) throw new OpError("Use a column once.");
    collect(s);
    selected.add(key);
  }
  for (const f of q.filters ?? []) collect(f.field);
  if (q.sort) collect(q.sort.field);
  return refs;
}
export function typeFor(s: Selector, resolved: Map<string, CatalogItem>): ValueType {
  return s.kind === "core" ? coreTypes[s.field] : resolved.get(s.fieldId)!.valueType;
}
export function filterValue(f: Filter, resolved: Map<string, CatalogItem>) {
  const type = typeFor(f.field, resolved);
  if (!supported(type).includes(f.op))
    throw new OpError("This comparison is unavailable for the selected type.");
  if (f.op === "empty" || f.op === "present") {
    if (f.value !== undefined)
      throw new OpError("Remove the comparison value to filter for blank or present.");
    return null;
  }
  if (f.value === undefined) throw new OpError("Enter a filter value.");
  if (f.op === "contains" || f.op === "starts") {
    if (!f.value.trim()) throw new OpError("Enter nonblank search text.");
    return f.value;
  }
  if (type === "BOOLEAN" && f.value !== "true" && f.value !== "false")
    throw new OpError("Use true or false.");
  const value = type === "BOOLEAN" ? f.value === "true" : f.value;
  const options = f.field.kind === "custom" ? resolved.get(f.field.fieldId)!.options : [];
  return normalize({ valueType: type, options }, { type, value }, true);
}
export async function resolveQuery(tx: Tx, userId: string, q: Definition, columns: Column[], write = false) {
  const refs = references(q, columns);
  const fields = await resolve(tx, userId, q.kind, refs, write);
  const comparisons = (q.filters ?? []).map((f) => ({ f, value: filterValue(f, fields) }));
  return { fields, comparisons };
}
export function ensureKind(expected: Kind, actual: string) {
  if (expected !== actual) throw new OpError("Select a view from this record type.");
}
