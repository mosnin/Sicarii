"use client";
import { useState, useRef, useEffect, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Choice } from "@/components/ui/choice";
import { display } from "@/lib/sales/records/normalize";
import { units } from "@/lib/sales/workbook/math";
import { changeInput, results } from "@/lib/sales/workbook/exchange";
import { reasons } from "@/lib/sales/workbook/formula";
import type { Row, Column } from "@/lib/sales/workbook/contract";
import { Resizer } from "../views/record-grid";
import { useColumnWidths, useTableMotion, move } from "../views/table-behaviors";
import { Check } from "../views/panel";
import { local } from "../views/client";
import { Typed, downloadCSV, type EditorData, type Calculation } from "./shared";
import ui from "./workbook.module.css";

export type RecordName = { name: string; identity: string };
export type Names = Map<string, RecordName>;
type Props = EditorData & {
  rows: Row[];
  names: Names;
  result?: Calculation;
  change: (rows: Row[]) => void;
  details: (id: string) => void;
  disabled: boolean;
};
type Sort = { key: string; descending: boolean };
const layouts = [
  { value: "auto", label: "Automatic" },
  { value: "table", label: "Table" },
  { value: "records", label: "Record list" },
] as const;
type Layout = (typeof layouts)[number]["value"];
function useLayout(key: string) {
  const frame = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  const [layout, select] = useState<Layout>(() => {
    const stored = local(key);
    return layouts.find((l) => l.value === stored)?.value ?? "auto";
  });
  useEffect(() => {
    const target = frame.current;
    if (!target) return;
    const limit = parseFloat(getComputedStyle(target).getPropertyValue("--ads-breakpoint-small"));
    const watch = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width <= limit));
    watch.observe(target);
    return () => watch.disconnect();
  }, []);
  return {
    frame,
    layout,
    stacked: layout === "records" || (layout === "auto" && compact),
    choose: (next: Layout) => {
      select(next);
      local(key, next);
    },
  };
}
type Outcome = Calculation["rows"][number];
const value = (row: Row, col: Column) => String(row.inputs?.find((v) => v.column === col.id)?.value ?? "");
function initial(key: string, columns: Column[]) {
  try {
    const ids = JSON.parse(local(key) ?? "[]");
    return Array.isArray(ids) ? columns.map((c) => c.id).filter((k) => ids.includes(k)) : [];
  } catch {
    return [];
  }
}

export function Grid({ book, rows, session, names, result, change, details, disabled }: Props) {
  const d = book.version.definition;
  const id = "workbook:v1:" + session.marker + ":" + book.id;
  const { frame, layout, stacked, choose } = useLayout(id + ":layout");
  const { widths, update } = useColumnWidths(id + ":widths");
  const [hidden, hide] = useState<string[]>(() => initial(id + ":hidden", d.columns));
  const [chooser, show] = useState(false);
  const [issues, filter] = useState(false);
  const [sort, order] = useState<Sort>();
  const [phrase, search] = useState("");
  const [message, announce] = useState("");
  const [focus, active] = useState({ row: "", key: "" });
  const table = useRef<HTMLTableElement>(null);
  const entries = new Map(result?.rows.map((r) => [r.id, r]));
  const available = d.columns.map((col, i) => ({ col, i })).filter((x) => !hidden.includes(x.col.id));
  const cols = available.length ? available : d.columns.map((col, i) => ({ col, i }));
  const indices = new Map(d.columns.map((col, i) => [col.id, i]));
  const effective = sort && (sort.key === "id" || (result && !hidden.includes(sort.key))) ? sort : undefined;
  const target = indices.get(effective?.key ?? "");
  const identity = (id: string) => names.get(id) ?? { name: "Unavailable record", identity: id };
  const query = phrase.toLowerCase().trim();
  const list = rows.filter((r) => {
    const item = entries.get(r.id);
    if (result && issues && !item?.issues?.length) return false;
    const name = identity(r.id);
    return !query || [r.id, name.name, name.identity].some((t) => t.toLowerCase().includes(query));
  });
  if (effective)
    list.sort((a, b) => {
      const x = target === undefined ? identity(a.id).name : entries.get(a.id)?.values[target];
      const y = target === undefined ? identity(b.id).name : entries.get(b.id)?.values[target];
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      const cmp =
        target !== undefined && result?.columns[target]?.type === "NUMBER"
          ? units(x) < units(y)
            ? -1
            : units(x) > units(y)
              ? 1
              : 0
          : x.localeCompare(y, undefined, { numeric: true });
      return effective.descending ? -cmp : cmp;
    });
  const size = (key: string) => widths[key] ?? (key === "id" ? 218 : 172);
  const keys = ["id", ...cols.map((x) => x.col.id)];
  const validFocus = list.some((x) => x.id === focus.row) && keys.includes(focus.key);
  const rowOrder = list.map((r) => r.id).join("/");
  useTableMotion(table, rowOrder, stacked ? 1 : 0);
  function cell(row: string, k: string, text: string) {
    const on = validFocus ? focus.row === row && focus.key === k : list[0]?.id === row && k === "id";
    return {
      "data-grid": "true",
      "data-copy": text,
      tabIndex: on ? 0 : -1,
      onFocus: () => {
        if (!on) active({ row, key: k });
      },
    };
  }
  function head(key: string, label: string) {
    if (stacked)
      return (
        <th key={key} scope="col">
          {label}
        </th>
      );
    const selected = effective?.key === key;
    const canSort = key === "id" || !!result;
    return (
      <th
        key={key}
        scope="col"
        aria-sort={selected ? (effective?.descending ? "descending" : "ascending") : undefined}
      >
        {canSort ? (
          <Button
            size="bare"
            variant="ghost"
            className={ui.sort}
            aria-label={"Sort by " + label}
            onClick={() =>
              order(
                selected
                  ? effective.descending
                    ? undefined
                    : { key, descending: true }
                  : { key, descending: false },
              )
            }
          >
            <span data-value>{label}</span>
            {selected && <small>{effective.descending ? "Desc" : "Asc"}</small>}
          </Button>
        ) : (
          <div className={ui.sort}>
            <span data-value>{label}</span>
          </div>
        )}
        <Resizer
          className={ui.resizer}
          width={size(key)}
          name={label}
          change={(w, save) => update(key, w, save)}
        />
      </th>
    );
  }
  function data(r: Row, c: Column, i: number, resultRow?: Outcome) {
    const v = resultRow?.values[i];
    const error = resultRow?.issues?.find((x) => x.column === c.id)?.issue;
    const type = result?.columns[i]?.type;
    const input = c.kind === "input";
    const raw = input ? value(r, c) : (v ?? "");
    return (
      <td
        key={c.id}
        {...cell(r.id, c.id, raw)}
        data-number={type === "NUMBER" || (input && c.valueType === "NUMBER")}
      >
        {stacked && (
          <span aria-hidden="true" className={ui.meta}>
            {c.label}
          </span>
        )}
        {input ? (
          <div className={ui.fieldCell}>
            <Typed
              type={c.valueType}
              label={c.label + " for " + identity(r.id).name}
              raw={raw}
              compact
              change={(v) => change(rows.map((x) => (x.id === r.id ? changeInput(r, c, v) : x)))}
            />
            {error && <small data-error={error !== "blank"}>{reasons[error]}</small>}
          </div>
        ) : error ? (
          <span data-value className={ui.issue} data-error={error !== "blank"}>
            {reasons[error]}
          </span>
        ) : type ? (
          <span data-value className={ui.output}>
            {display(type, v ?? null)}
          </span>
        ) : (
          <span className={ui.meta}>
            {c.kind === "enrichment" ? "Treg" : c.kind === "crm" ? "CRM" : "Formula"}
          </span>
        )}
      </td>
    );
  }
  function toggle(key: string, on: boolean) {
    const next = on ? hidden.filter((k) => k !== key) : [...hidden, key];
    hide(next);
    local(id + ":hidden", JSON.stringify(next));
  }
  return (
    <section ref={frame} className={ui.stack} aria-label="Working set">
      <div className={ui.apart}>
        <div className={ui.filters}>
          <Input
            size="sm"
            placeholder="Filter selected records"
            aria-label="Filter selected records"
            className={ui.filter}
            value={phrase}
            onChange={(e) => search(e.target.value)}
          />
          <span className={ui.meta}>
            {list.length} of {rows.length}
          </span>
          {result && (
            <Check id="issues-only" checked={issues} onChange={filter}>
              Issues only
            </Check>
          )}
        </div>
        <div className={ui.line}>
          <Button size="sm" variant="ghost" aria-expanded={chooser} onClick={() => show(!chooser)}>
            Display
          </Button>
          {result && (
            <Button
              size="sm"
              variant="outline"
              disabled={!list.length || disabled}
              onClick={() =>
                downloadCSV(
                  "workbook-results",
                  results(
                    result,
                    list.map((r) => r.id),
                    keys,
                  ),
                )
              }
            >
              Export visible rows
            </Button>
          )}
        </div>
      </div>
      {chooser && (
        <fieldset className={ui.block}>
          <legend className="sr-only">Visible columns</legend>
          <div className={ui.pair}>
            <Choice label="Layout" value={layout} options={layouts} onChange={choose} />
            <Choice
              label="Order by"
              value={effective?.key ?? ""}
              options={[
                { value: "", label: "Selection order" },
                { value: "id", label: "Record" },
                ...(result ? cols.map(({ col }) => ({ value: col.id, label: col.label })) : []),
              ]}
              onChange={(key) => order(key ? { key, descending: false } : undefined)}
            />
            {effective && (
              <Choice
                label="Direction"
                value={effective.descending ? "desc" : "asc"}
                options={[
                  { value: "asc", label: "Ascending" },
                  { value: "desc", label: "Descending" },
                ]}
                onChange={(v) => order({ key: effective.key, descending: v === "desc" })}
              />
            )}
          </div>
          <div className={ui.line}>
            {d.columns.map((c) => (
              <Check
                key={c.id}
                id={"show-" + c.id}
                checked={keys.includes(c.id)}
                disabled={cols.length === 1 && keys.includes(c.id)}
                onChange={(on) => toggle(c.id, on)}
              >
                {c.label}
              </Check>
            ))}
          </div>
          <p>
            Filtering and hiding columns affect export. Calculations and updates include the entire working
            set.
          </p>
        </fieldset>
      )}
      <fieldset className={ui.tableBox} disabled={disabled}>
        <div
          className={ui.scroll}
          data-stacked={stacked}
          style={{ "--book-first": size("id") + "px" } as CSSProperties}
          role="region"
          tabIndex={0}
          aria-label="Workbook table"
        >
          <table
            className={ui.table}
            data-stacked={stacked}
            ref={table}
            style={{ width: stacked ? "100%" : "max(100%, " + keys.reduce((w, k) => w + size(k), 0) + "px)" }}
            onKeyDown={(e) => move(e, announce, 0)}
          >
            <caption className="sr-only">
              {book.name}. Arrow keys move between cells. Press Enter to edit or inspect a record.
            </caption>
            {!stacked && (
              <colgroup>
                {keys.map((k, i) => (
                  <col key={k} style={{ width: i === keys.length - 1 ? undefined : size(k) }} />
                ))}
              </colgroup>
            )}
            <thead className={stacked ? "sr-only" : undefined}>
              <tr>
                {head("id", "Record")}
                {cols.map(({ col }) => head(col.id, col.label))}
              </tr>
            </thead>
            <tbody>
              {list.map((r) => {
                const info = identity(r.id);
                const record = entries.get(r.id);
                return (
                  <tr key={r.id} data-key={r.id}>
                    <td {...cell(r.id, "id", info.name)}>
                      <Button
                        type="button"
                        size="bare"
                        variant="ghost"
                        className={ui.record}
                        aria-label={"Inspect " + info.name}
                        onClick={() => details(r.id)}
                      >
                        <span data-value>{info.name}</span>
                        <small>{info.identity || r.id}</small>
                      </Button>
                    </td>
                    {cols.map(({ col, i }) => data(r, col, i, record))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </fieldset>
      {!list.length && <p>No selected records match this filter.</p>}
      <span role="status" className="sr-only">
        {message}
      </span>
    </section>
  );
}
