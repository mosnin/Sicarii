"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Choice } from "@/components/ui/choice";
import { Input } from "@/components/ui/input";
import { coreColumns, titles, keyOf, type Kind, type Selector, type Ref } from "@/lib/sales/records/contract";
import {
  attributesByKind,
  column,
  key,
  op,
  scalar,
  type Arg,
  type Column,
  type Op,
  type Scalar,
} from "@/lib/sales/workbook/contract";
import { countArgs, literal } from "@/lib/sales/workbook/formula";
import { attributes, operations } from "@/lib/sales/workbook/templates";
import { columnFor, label, readable, type Catalog } from "../views/client";
import { Contents, Problem, Check } from "../views/panel";
import { Typed, pick } from "./shared";
import ui from "./workbook.module.css";

const types = pick(scalar.options, (t) => titles[t]);
const kinds: Record<Column["kind"], string> = {
  input: "Input",
  crm: "CRM field",
  enrichment: "Treg evidence",
  formula: "Formula",
};
const sources = pick(
  column.options.map((c) => c.shape.kind.value),
  (k) => kinds[k],
);
const operators = pick(op.options, (x) => operations[x][0]);
const initial = (t: Scalar): Arg => ({
  op: "literal",
  type: t,
  value: t === "BOOLEAN" ? true : t === "NUMBER" ? "0" : "",
});
const display = (a: Arg, cols: Column[]) =>
  a.op === "ref"
    ? (cols.find((c) => c.id === a.column)?.label ?? a.column)
    : a.type === "TEXT"
      ? JSON.stringify(a.value)
      : String(a.value);

export function describe(col: Column, columns: Column[], catalog: Catalog) {
  switch (col.kind) {
    case "crm":
      return "CRM / " + label(col.field, catalog);
    case "input":
      return "Input / " + titles[col.valueType];
    case "enrichment":
      return "Treg / " + attributes[col.attribute] + " / " + col.freshForMinutes + " min";
    case "formula":
      return (
        operations[col.expression.op][0] +
        " (" +
        col.expression.args.map((a) => display(a, columns)).join(", ") +
        ")"
      );
  }
}
export function blank(cols: Column[]): Column {
  let n = cols.length + 1;
  while (cols.some((c) => c.id === "column_" + n)) n++;
  return { id: "column_" + n, kind: "input", label: "", valueType: "NUMBER" };
}
function selectorKey(s: Selector) {
  return s.kind === "core" ? keyOf(s) : s.fieldId + "/" + s.definitionRevision;
}
const refKey = (s: Ref) => s.fieldId + "/" + s.definitionRevision;
type Args = { columns: Column[]; index: number; arg: Arg; change: (v: Arg) => void };
function Argument({ columns, index, arg, change }: Args) {
  const title = "Argument " + (index + 1);
  const current = arg.op === "literal" ? "literal" : "ref:" + arg.column;
  return (
    <div className={ui.nest}>
      <Choice
        label={title}
        value={current}
        options={[
          ...columns.map((col) => ({ label: col.label + " (" + col.id + ")", value: "ref:" + col.id })),
          { label: "Constant", value: "literal" },
        ]}
        onChange={(v) => change(v === "literal" ? initial("NUMBER") : { op: "ref", column: v.slice(4) })}
      />
      {arg.op === "literal" && (
        <div className={ui.pair}>
          <Choice
            label={title + " type"}
            value={arg.type}
            options={types}
            onChange={(t) => change(initial(t))}
          />
          <Typed
            label={title + " value"}
            type={arg.type}
            required
            raw={String(arg.value)}
            change={(v) => change({ ...arg, value: arg.type === "BOOLEAN" ? v === "true" : v })}
          />
        </div>
      )}
    </div>
  );
}
type Props = {
  start: Column;
  columns: Column[];
  catalog: Catalog;
  kind: Kind;
  creating: boolean;
  done: (v: Column) => void;
  back: () => void;
};
export function ColumnForm({ start, columns, catalog, kind, creating, done, back }: Props) {
  const [col, set] = useState(start);
  const [message, fail] = useState("");
  const [manualKey, lockKey] = useState(!creating);
  const [minutes, setMinutes] = useState(String(start.kind === "enrichment" ? start.freshForMinutes : 60));
  const custom = [...catalog.values()].filter((f) => !f.archived);
  const fields: Selector[] = [
    ...coreColumns[kind].map((field) => ({ kind: "core" as const, field })),
    ...custom.map(columnFor),
  ];
  const other = columns.filter((c) => c.id !== start.id);
  const choices = fields.map((f) => ({
    label: label(f, catalog) + (f.kind === "custom" ? " (custom)" : ""),
    value: selectorKey(f),
  }));
  const taken = new Set(other.map((c) => c.target?.fieldId));
  const destinations = custom
    .filter((f) => f.valueType !== "SINGLE_SELECT" && !taken.has(f.fieldId))
    .map((f) => ({
      label: f.label + " (" + titles[f.valueType] + ")",
      value: f.fieldId + "/" + f.revision,
      ref: { fieldId: f.fieldId, definitionRevision: f.revision },
    }));
  const args = (operator: Op) =>
    Array.from(
      { length: countArgs(operator)[0] },
      (_, i): Arg => (other[i] ? { op: "ref", column: other[i].id } : initial("NUMBER")),
    );
  function changeType(type: Column["kind"]) {
    const base = { label: col.label, id: col.id };
    if (type === "input") set({ ...base, kind: type, valueType: "NUMBER" });
    if (type === "crm") set({ ...base, kind: type, field: fields[0] });
    if (type === "enrichment")
      set({ ...base, kind: type, attribute: attributesByKind[kind][0], freshForMinutes: 60 });
    if (type === "formula") set({ ...base, kind: type, expression: { op: "add", args: args("add") } });
    fail("");
  }
  function changeArgs(values: Arg[]) {
    if (col.kind === "formula") set({ ...col, expression: { op: col.expression.op, args: values } });
  }
  function save(e: FormEvent) {
    e.preventDefault();
    try {
      if (!key.safeParse(col.id).success)
        throw Error(
          "Use a unique lowercase key starting with a letter, up to 36 characters. Avoid id and receipt.",
        );
      if (other.some((c) => c.id === col.id)) throw Error("This column key is already in use.");
      if (!col.label.trim()) throw Error("Name the column.");
      const parsed = column.safeParse({
        ...col,
        label: col.label.trim(),
        ...(col.kind === "enrichment" && { freshForMinutes: Number(minutes) }),
      });
      if (!parsed.success) throw Error("Check the label, data type and column settings.");
      if (col.kind === "formula")
        for (const a of col.expression.args) {
          if (a.op === "literal") literal(a);
          else if (!other.some((c) => c.id === a.column))
            throw Error("Choose an existing column for each reference.");
        }
      if (col.kind === "crm" && !fields.some((f) => selectorKey(f) === selectorKey(col.field)))
        throw Error("Choose a current CRM field.");
      if (col.target && !destinations.some((x) => x.value === refKey(col.target!)))
        throw Error("Choose a current destination.");
      done(parsed.data);
    } catch (e) {
      fail(readable(e));
    }
  }
  const exp = col.kind === "formula" ? col.expression : undefined;
  return (
    <Contents
      title={creating ? "Add column" : "Edit column"}
      subtitle="Save the workbook after configuring its columns."
    >
      <form className={ui.stack} onSubmit={save}>
        <label className={ui.field}>
          Column name
          <Input
            value={col.label}
            required
            maxLength={72}
            onChange={(e) => {
              const value = e.target.value;
              const id = value
                .toLowerCase()
                .replace(/^[^a-z]*/, "")
                .replace(/[^a-z0-9]+/g, "_")
                .replace(/_$/, "")
                .slice(0, 36);
              set({ ...col, label: value, ...(!manualKey && { id: id || start.id }) });
            }}
          />
        </label>
        <label className={ui.field}>
          Column key
          <Input
            value={col.id}
            required
            readOnly={!creating}
            maxLength={36}
            onChange={(e) => {
              lockKey(true);
              set({ ...col, id: e.target.value });
            }}
          />
        </label>
        <Choice label="Column source" value={col.kind} options={sources} onChange={changeType} />
        {col.kind === "input" && (
          <Choice
            label="Value type"
            value={col.valueType}
            options={types}
            onChange={(valueType) => set({ ...col, valueType })}
          />
        )}
        {col.kind === "crm" && (
          <Choice
            label="CRM field"
            value={selectorKey(col.field)}
            options={choices}
            placeholder="Select the current field"
            onChange={(v) => set({ ...col, field: fields.find((f) => selectorKey(f) === v)! })}
          />
        )}
        {col.kind === "enrichment" && (
          <>
            <Choice
              label="Treg attribute"
              value={col.attribute}
              options={pick(attributesByKind[kind], (a) => attributes[a])}
              onChange={(attribute) => set({ ...col, attribute })}
            />
            <label className={ui.field}>
              Maximum age in minutes
              <Input
                type="number"
                min={1}
                max={360}
                step={1}
                required
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
              />
            </label>
            {other.length > 0 && (
              <fieldset className={ui.nest}>
                <legend>Require values from</legend>
                <p>Select up to six prerequisites. An empty or invalid cell prevents a lookup.</p>
                {other.map((c) => {
                  const required = col.dependsOn ?? [];
                  return (
                    <Check
                      key={c.id}
                      id={"depends-" + c.id}
                      checked={required.includes(c.id)}
                      disabled={required.length >= 6 && !required.includes(c.id)}
                      onChange={(on) =>
                        set({
                          ...col,
                          dependsOn: on ? [...required, c.id] : required.filter((k) => k !== c.id),
                        })
                      }
                    >
                      {c.label}
                    </Check>
                  );
                })}
              </fieldset>
            )}
          </>
        )}
        {col.kind === "formula" && exp && (
          <>
            <Choice
              label="Operation"
              options={operators}
              value={exp.op}
              onChange={(v) => set({ ...col, expression: { op: v, args: args(v) } })}
            />
            <p>{operations[exp.op][1]}</p>
            {exp.args.map((a, i) => (
              <Argument
                key={i}
                index={i}
                columns={other}
                arg={a}
                change={(next) => changeArgs(exp.args.map((x, j) => (j === i ? next : x)))}
              />
            ))}
            <div className={ui.line}>
              {exp.args.length < countArgs(exp.op)[1] && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => changeArgs([...exp.args, initial("NUMBER")])}
                >
                  Add argument
                </Button>
              )}
              {exp.args.length > countArgs(exp.op)[0] && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => changeArgs(exp.args.slice(0, -1))}
                >
                  Remove last argument
                </Button>
              )}
            </div>
          </>
        )}
        <Choice
          label="Propose changes to"
          value={col.target ? refKey(col.target) : ""}
          placeholder="Choose a current destination"
          options={[{ value: "", label: "No CRM changes" }, ...destinations]}
          onChange={(v) => set({ ...col, target: destinations.find((o) => o.value === v)?.ref })}
        />
        <p>Only a matching custom type can receive values. An admin reviews every update.</p>
        <Problem text={message} />
        <div className={ui.line}>
          <Button type="submit">{creating ? "Add to workbook" : "Update column"}</Button>
          <Button type="button" variant="ghost" onClick={back}>
            Cancel
          </Button>
        </div>
      </form>
    </Contents>
  );
}
