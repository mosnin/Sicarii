"use client";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  coreColumns,
  selectorOf,
  keyOf,
  titles,
  supported,
  maxRefs,
  type Filter,
  type Selector,
  type Column,
  type Definition,
  type Presentation,
  type Operator,
  type Content,
  type Kind,
  type CatalogItem,
} from "@/lib/sales/records/contract";
import { display, normalize } from "@/lib/sales/records/normalize";
import {
  columnFor,
  columnKey,
  typeFor,
  label,
  readable,
  useWrite,
  type View,
  type Session,
  type Catalog,
  type Draft,
} from "./client";
import { Check, Contents, Problem, ValueControl } from "./panel";
import ui from "./views.module.css";

function allColumns(kind: Kind, catalog: Catalog): Column[] {
  return [...coreColumns[kind], ...[...catalog.values()].filter((f) => !f.archived).map(columnFor)];
}
export const signs: Record<Operator, string> = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  starts: "starts with",
  lt: "less than",
  lte: "at most",
  gt: "greater than",
  gte: "at least",
  empty: "is blank",
  present: "has a value",
};
export function sentence(f: Filter, catalog: Catalog) {
  const details = f.field.kind === "custom" ? catalog.get(f.field.fieldId) : undefined;
  return [
    label(f.field, catalog),
    signs[f.op],
    f.value === undefined ? "" : display(typeFor(f.field, catalog), f.value, details?.options),
  ]
    .join(" ")
    .trimEnd();
}
function optionsFor(s: Selector, catalog: Catalog): CatalogItem["options"] {
  return s.kind === "custom" ? (catalog.get(s.fieldId)?.options ?? []) : [];
}
type FilterProps = { catalog: Catalog; definition: Definition; done: (q: Definition) => void };
export function Filters({ catalog, definition, done }: FilterProps) {
  const [tests, set] = useState(definition.filters ?? []);
  const [logic, combine] = useState(definition.logic ?? "all");
  const [tags, tag] = useState(definition.tags?.join(", ") ?? "");
  const [problem, fail] = useState("");
  const cols = allColumns(definition.kind, catalog);
  function change(i: number, f: Filter) {
    set(tests.map((v, j) => (i === j ? f : v)));
    fail("");
  }
  function apply(e: FormEvent) {
    e.preventDefault();
    const values = [
      ...new Set(
        tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    ];
    if (values.length > 8 || values.some((t) => t.length > 80)) {
      fail("Use at most eight tags of up to 80 characters.");
      return;
    }
    try {
      const filters = tests.map((f) => {
        if (f.op === "empty" || f.op === "present") return { field: f.field, op: f.op };
        const type = typeFor(f.field, catalog);
        const raw = f.value ?? "";
        if (f.op === "contains" || f.op === "starts") {
          if (!raw.trim()) throw new Error("Enter a value in each search rule.");
          return f;
        }
        if (type === "BOOLEAN" && !raw) throw new Error("Choose yes or no.");
        return {
          ...f,
          value: normalize(
            { valueType: type, options: optionsFor(f.field, catalog) },
            { type, value: type === "BOOLEAN" ? raw === "true" : raw },
            true,
          ),
        };
      });
      done({
        ...definition,
        logic: filters.length ? logic : undefined,
        filters: filters.length ? filters : undefined,
        tags: values.length ? values : undefined,
      });
    } catch (err) {
      fail(readable(err));
    }
  }
  function reset() {
    set([]);
    tag("");
    combine("all");
    fail("");
  }
  return (
    <Contents title="Filter records" subtitle="Search text and tags apply to the whole selection.">
      <form className={ui.stack} onSubmit={apply}>
        <label>
          Tags to include
          <Input value={tags} placeholder="Separate with commas" onChange={(e) => tag(e.target.value)} />
        </label>
        <label>
          Match
          <select value={logic} onChange={(e) => combine(e.target.value as "all" | "any")}>
            <option value="all">All conditions</option>
            <option value="any">Any condition</option>
          </select>
        </label>
        {tests.map((f, i) => {
          const type = typeFor(f.field, catalog);
          return (
            <fieldset key={i} className={ui.section}>
              <legend className="sr-only">Condition {i + 1}</legend>
              <div className={ui.apart}>
                <span>Condition {i + 1}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={"Remove condition " + (i + 1)}
                  onClick={() => set(tests.filter((_, j) => i !== j))}
                >
                  Remove
                </Button>
              </div>
              <div className={ui.pair}>
                <label>
                  Field
                  <select
                    value={keyOf(f.field)}
                    onChange={(e) =>
                      change(i, {
                        field: selectorOf(cols.find((col) => columnKey(col) === e.target.value)!),
                        op: "eq",
                        value: "",
                      })
                    }
                  >
                    {cols.map((col) => (
                      <option key={columnKey(col)} value={columnKey(col)}>
                        {label(selectorOf(col), catalog)}
                        {typeof col === "string" ? "" : " · " + catalog.get(col.fieldId)?.key}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Operator
                  <select
                    value={f.op}
                    onChange={(e) => {
                      const op = e.target.value as Operator;
                      change(i, {
                        ...f,
                        op,
                        value: op === "empty" || op === "present" ? undefined : (f.value ?? ""),
                      });
                    }}
                  >
                    {supported(type).map((op) => (
                      <option key={op} value={op}>
                        {signs[op]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {f.op !== "empty" && f.op !== "present" && (
                <ValueControl
                  type={type === "URL" && (f.op === "contains" || f.op === "starts") ? "TEXT" : type}
                  filter
                  options={optionsFor(f.field, catalog)}
                  raw={f.value ?? ""}
                  update={(value) => change(i, { ...f, value })}
                />
              )}
            </fieldset>
          );
        })}
        <Problem text={problem} />
        <div className={ui.inline}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={tests.length >= 10}
            onClick={() =>
              set([...tests, { field: { kind: "core", field: "name" }, op: "contains", value: "" }])
            }
          >
            Add condition
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={reset}>
            Clear filters
          </Button>
        </div>
        <div className={ui.inline}>
          <Button size="sm" type="submit">
            Apply filters
          </Button>
        </div>
      </form>
    </Contents>
  );
}

export function Columns({
  kind,
  catalog,
  display: base,
  done,
}: {
  kind: Kind;
  catalog: Catalog;
  display: Presentation;
  done: (v: Presentation) => void;
}) {
  const [columns, set] = useState(base.columns);
  const [density, size] = useState(base.density);
  const [search, find] = useState("");
  const active = new Set(columns.map(columnKey));
  const custom = columns.filter((c) => typeof c !== "string").length;
  const visible = allColumns(kind, catalog).filter(
    (col) =>
      !active.has(columnKey(col)) &&
      label(selectorOf(col), catalog).toLowerCase().includes(search.trim().toLowerCase()),
  );
  function move(i: number, to: number) {
    const next = [...columns];
    next.splice(to, 0, ...next.splice(i, 1));
    set(next);
  }
  return (
    <Contents
      title="Columns and density"
      subtitle="Choose up to 12 columns, including up to eight custom fields across this view."
      action={
        <Button size="sm" onClick={() => done({ ...base, density, columns })}>
          Apply columns
        </Button>
      }
    >
      <label>
        Row spacing
        <select value={density} onChange={(e) => size(e.target.value as Presentation["density"])}>
          <option value="compact">Compact</option>
          <option value="comfortable">Comfortable</option>
        </select>
      </label>
      <section className={ui.section}>
        <h3>Visible · {columns.length}</h3>
        <ol className={ui.list}>
          {columns.map((col, i) => {
            const s = selectorOf(col),
              name = label(s, catalog);
            return (
              <li key={columnKey(col)}>
                <div className={ui.apart}>
                  <div className={ui.summary}>
                    <strong>{name}</strong>
                    <small>
                      {titles[typeFor(s, catalog)]}
                      {typeof col === "string" ? "" : " · " + catalog.get(col.fieldId)?.key}
                    </small>
                  </div>
                  <div className={ui.inline}>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!i}
                      aria-label={"Move " + name + " up"}
                      onClick={() => move(i, i - 1)}
                    >
                      Up
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={i === columns.length - 1}
                      aria-label={"Move " + name + " down"}
                      onClick={() => move(i, i + 1)}
                    >
                      Down
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={columns.length === 1}
                      aria-label={"Hide " + name}
                      onClick={() => set(columns.filter((_, j) => j !== i))}
                    >
                      Hide
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </section>
      <section className={ui.section}>
        <h3>Available</h3>
        <div data-transient="">
          <Input
            aria-label="Search columns"
            type="search"
            placeholder="Find a column"
            value={search}
            onChange={(e) => find(e.target.value)}
          />
        </div>
        {!visible.length && <p>No more columns match.</p>}
        {visible.map((col) => (
          <div key={columnKey(col)} className={ui.apart}>
            <div className={ui.summary}>
              <strong>{label(selectorOf(col), catalog)}</strong>
              <small>
                {titles[typeFor(selectorOf(col), catalog)]}
                {typeof col === "string" ? "" : " · " + catalog.get(col.fieldId)?.key}
              </small>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={columns.length >= 12 || (typeof col !== "string" && custom >= maxRefs)}
              aria-label={"Show " + label(selectorOf(col), catalog)}
              onClick={() => set([...columns, col])}
            >
              Show
            </Button>
          </div>
        ))}
      </section>
    </Contents>
  );
}

type SaveProps = {
  locked: boolean;
  session: Session;
  draft: Draft;
  view?: View;
  finish: (id: string | undefined, msg: string) => void;
};
export function SaveView({ session, draft, view, finish, locked }: SaveProps) {
  const canEdit = view && (view.visibility === "WORKSPACE" ? session.admin : view.mine);
  const [copy, duplicate] = useState(!canEdit);
  const [name, rename] = useState(view ? (canEdit ? view.name : view.name + " copy") : "");
  const [shared, publish] = useState(!!(canEdit && view?.visibility === "WORKSPACE"));
  const [remove, ask] = useState(false);
  const { busy, submit, error } = useWrite(session);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (locked || busy || remove) return;
    const values: Content = {
      ...draft,
      schemaVersion: 2,
      name: name.trim(),
      visibility: shared ? "WORKSPACE" : "PRIVATE",
    };
    const response = await submit("views", "POST", {
      ...values,
      ...(view && !copy && { existing: { id: view.id, revision: view.revision } }),
    });
    if (response?.id) finish(response.id, shared ? "Workspace view saved." : "Private view saved.");
  }
  async function discard() {
    if (!view || busy || !canEdit) return;
    const response = await submit("views", "DELETE", { id: view.id, revision: view.revision });
    if (response?.removed) finish(undefined, "View removed. All records kept.");
  }
  return (
    <Contents
      title={view ? "Manage view" : "Save view"}
      subtitle="Keep the current filters, sort, columns and row spacing."
    >
      <form onSubmit={save}>
        <fieldset aria-busy={busy} disabled={busy} className={ui.stack}>
          {remove && view ? (
            <div className={ui.stack}>
              <strong>Remove {view.name}?</strong>
              <p>
                {view.visibility === "WORKSPACE" ? "The whole workspace will lose this view. " : ""}No records
                or fields will be deleted.
              </p>
              <div className={ui.inline}>
                <Button size="sm" type="button" variant="destructive" onClick={discard}>
                  Confirm removal
                </Button>
                <Button size="sm" type="button" variant="outline" onClick={() => ask(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <>
              {locked && <p>Review changed definitions before saving this view.</p>}
              <fieldset className={ui.stack} disabled={locked}>
                {canEdit && (
                  <Check
                    id="duplicate-view"
                    checked={copy}
                    onChange={(v) => {
                      duplicate(v);
                      publish(!v && view?.visibility === "WORKSPACE");
                      rename(view!.name + (v ? " copy" : ""));
                    }}
                  >
                    Save a copy
                  </Check>
                )}
                <label>
                  View name
                  <Input required maxLength={80} value={name} onChange={(e) => rename(e.target.value)} />
                </label>
                {session.admin && (
                  <Check
                    id="workspace-view"
                    checked={shared}
                    disabled={!copy && !view?.mine}
                    onChange={publish}
                  >
                    Share with workspace
                  </Check>
                )}
                <p>
                  {shared
                    ? "Members and authorized agents can read this view, including text used in filters."
                    : "Only you can see this saved view."}
                </p>
              </fieldset>
              <div className={ui.inline}>
                <Button size="sm" type="submit" disabled={locked || !name.trim()}>
                  {copy ? "Save view" : "Update view"}
                </Button>
                {canEdit && !copy && (
                  <Button size="sm" type="button" variant="ghost" onClick={() => ask(true)}>
                    Remove view
                  </Button>
                )}
              </div>
            </>
          )}
          <Problem text={error} />
        </fieldset>
      </form>
    </Contents>
  );
}
