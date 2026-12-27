"use client";
import Link from "next/link";
import { useRef, useState, type CSSProperties } from "react";
import { ChevronDown } from "@/components/jiggicons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { display } from "@/lib/sales/records/normalize";
import {
  keyOf,
  selectorOf,
  type Kind,
  type Column,
  type Presentation,
  type Selector,
  type CatalogItem,
} from "@/lib/sales/records/contract";
import type { Row } from "@/lib/sales/records/query";
import {
  type Session,
  type Catalog,
  type Sort,
  label,
  columnKey,
  typeFor,
  widthKey,
  recordLink,
} from "./client";
import { fit, move, useColumnWidths, useTableMotion, min, max } from "./table-behaviors";
import ui from "./views.module.css";

export type Edit = { field: CatalogItem; rows: Row[]; columns: Column[] };
type GridProps = {
  session: Session;
  catalog: Catalog;
  kind: Kind;
  columns: Column[];
  rows: Row[];
  sort: Sort;
  density: Presentation["density"];
  selected: string[];
  select: (ids: string[]) => void;
  sortBy: (field: Selector) => void;
  edit: (e: Edit) => void;
  announce: (msg: string) => void;
  loading: boolean;
  busy: boolean;
  disabled: boolean;
  offset: number;
};
export function Resizer({
  className,
  width,
  name,
  change,
}: {
  className?: string;
  width: number;
  name: string;
  change: (w: number, save: boolean) => void;
}) {
  const drag = useRef<{ start: number; width: number } | null>(null);
  function finish(x: number) {
    if (!drag.current) return;
    change(drag.current.width + x - drag.current.start, true);
    drag.current = null;
  }
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={"Resize " + name}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      className={className ?? ui.resizer}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.active = "true";
        drag.current = { start: e.clientX, width };
      }}
      onPointerMove={(e) => {
        if (drag.current) change(drag.current.width + e.clientX - drag.current.start, false);
      }}
      onPointerUp={(e) => finish(e.clientX)}
      onLostPointerCapture={(e) => {
        drag.current = null;
        delete e.currentTarget.dataset.active;
      }}
      onDoubleClick={(e) => change(fit(e.currentTarget), true)}
      onKeyDown={(e) => {
        switch (e.key) {
          case "ArrowLeft":
            change(width - 8, true);
            break;
          case "ArrowRight":
            change(width + 8, true);
            break;
          case "Home":
            change(min, true);
            break;
          case "End":
            change(max, true);
            break;
          case "Enter":
            change(fit(e.currentTarget), true);
            break;
          default:
            return;
        }
        e.preventDefault();
      }}
    />
  );
}
function baseSize(col: Column, catalog: Catalog) {
  if (col === "name") return 210;
  if (col === "email") return 238;
  const type = typeFor(selectorOf(col), catalog);
  return type === "NUMBER" ? 202 : type === "DATETIME" ? 204 : type === "DATE" ? 136 : 174;
}
function clipped(el: HTMLElement) {
  if (el.scrollWidth > el.clientWidth + 1) el.title = el.textContent ?? "";
  else el.removeAttribute("title");
}

export function RecordGrid({
  session,
  catalog,
  kind,
  columns,
  rows,
  sort,
  density,
  selected,
  select,
  sortBy,
  edit,
  announce,
  loading,
  busy,
  disabled,
  offset,
}: GridProps) {
  const table = useRef<HTMLTableElement>(null);
  const { widths, update } = useColumnWidths(widthKey(session, kind));
  const [focus, setFocus] = useState({ id: "", key: "" });
  const anchor = useRef("");
  const selectedSet = new Set(selected);
  const sizes = columns.map((c) => widths[columnKey(c)] ?? baseSize(c, catalog));
  const all = rows.length > 0 && selected.length === rows.length;
  const current = rows.some((r) => r.id === focus.id) && columns.some((c) => columnKey(c) === focus.key);
  const hasName = columns.includes("name");
  const controlWidth = hasName ? 38 : 114;
  const order = rows.map((r) => r.id).join("-");
  useTableMotion(table, order, offset);
  function check(id: string, index: number, checked: boolean, range = false) {
    const old = rows.findIndex((r) => r.id === anchor.current);
    const ids =
      range && old >= 0 ? rows.slice(Math.min(index, old), Math.max(index, old) + 1).map((r) => r.id) : [id];
    for (const item of ids) {
      if (checked) selectedSet.add(item);
      else selectedSet.delete(item);
    }
    anchor.current = id;
    select([...selectedSet]);
  }
  return (
    <div
      className={ui.scroller}
      style={{ "--control": controlWidth + "px", "--first": sizes[0] + "px" } as CSSProperties}
    >
      <table
        ref={table}
        role="grid"
        aria-label={kind === "contact" ? "Contact records" : "Company records"}
        aria-busy={busy}
        className={"twenty-table " + ui.grid}
        data-density={density}
        aria-multiselectable="true"
        aria-rowcount={-1}
        style={{ width: "max(100%, " + (controlWidth + sizes.reduce((s, w) => s + w, 0)) + "px)" }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && selected.length) {
            e.preventDefault();
            select([]);
            return;
          }
          move(e, announce);
        }}
      >
        <colgroup>
          <col style={{ width: controlWidth }} />
          {columns.map((col, i) => (
            <col key={columnKey(col)} style={{ width: i ? sizes[i] : undefined }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className={ui.check}>
              <Checkbox
                aria-label="Select this page"
                disabled={!rows.length || disabled}
                checked={all ? true : selected.length ? "indeterminate" : false}
                onCheckedChange={({ checked }) => {
                  anchor.current = "";
                  select(checked === true ? rows.map((r) => r.id) : []);
                }}
              />
            </th>
            {columns.map((col, i) => {
              const s = selectorOf(col),
                name = label(s, catalog),
                k = keyOf(s);
              const active = sort && keyOf(sort.field) === k ? sort.direction : undefined;
              return (
                <th
                  key={k}
                  scope="col"
                  data-number={typeFor(s, catalog) === "NUMBER"}
                  aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    className={ui.sorter}
                    aria-label={"Sort by " + name}
                    onClick={() => sortBy(s)}
                    disabled={disabled}
                  >
                    <span data-value="" onPointerEnter={(e) => clipped(e.currentTarget)}>
                      {name}
                    </span>
                    <ChevronDown animate="none" aria-hidden className={ui.arrow} />
                  </Button>
                  <Resizer name={name} width={sizes[i]} change={(w, save) => update(k, w, save)} />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: 6 }, (_, row) => (
                <tr key={row} aria-hidden="true" data-tb-state="loading">
                  <td />
                  <>
                    {columns.map((col, i) => (
                      <td key={columnKey(col)}>
                        <Skeleton className={i % 2 ? "h-3 w-1/2" : "h-3 w-2/3"} />
                      </td>
                    ))}
                  </>
                </tr>
              ))
            : rows.map((row, index) => {
                const target = recordLink(kind, row.id);
                const who = String(row.cells[columns.indexOf("name")] || row.id.slice(0, 8));
                return (
                  <tr
                    key={row.id}
                    data-key={row.id}
                    aria-rowindex={offset + index + 2}
                    aria-selected={selectedSet.has(row.id)}
                  >
                    <td
                      className={ui.check}
                      onMouseDownCapture={(e) => {
                        if (e.shiftKey && (e.target as HTMLElement).closest('[data-slot="checkbox"]'))
                          e.preventDefault();
                      }}
                      onClickCapture={(e) => {
                        if (
                          !e.shiftKey ||
                          disabled ||
                          !(e.target as HTMLElement).closest('[data-slot="checkbox"]')
                        )
                          return;
                        e.preventDefault();
                        e.stopPropagation();
                        check(row.id, index, !selectedSet.has(row.id), true);
                      }}
                      onKeyDownCapture={(e) => {
                        if (
                          !e.shiftKey ||
                          e.key !== " " ||
                          disabled ||
                          !(e.target as HTMLElement).closest('[data-slot="checkbox"]')
                        )
                          return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (!e.repeat) check(row.id, index, !selectedSet.has(row.id), true);
                      }}
                    >
                      <Checkbox
                        checked={selectedSet.has(row.id)}
                        disabled={disabled}
                        aria-label={"Select " + who}
                        onCheckedChange={({ checked }) => check(row.id, index, checked === true)}
                      />
                      {!hasName && (
                        <Link href={target} prefetch={false}>
                          Open
                        </Link>
                      )}
                    </td>
                    {columns.map((col, i) => {
                      const val = row.cells[i],
                        s = selectorOf(col),
                        k = keyOf(s),
                        name = label(s, catalog),
                        type = typeFor(s, catalog);
                      const field = s.kind === "custom" ? catalog.get(s.fieldId) : undefined;
                      const raw = Array.isArray(val) ? val[0] : val;
                      const text =
                        col === "name" && !raw ? "Unnamed " + kind : display(type, raw, field?.options);
                      const picked = current
                        ? focus.id === row.id && focus.key === k
                        : index === 0 && i === 0;
                      const node = (
                        <span data-value="" onPointerEnter={(e) => clipped(e.currentTarget)}>
                          {text}
                        </span>
                      );
                      return (
                        <td
                          key={k}
                          data-grid=""
                          tabIndex={picked ? 0 : -1}
                          data-number={type === "NUMBER"}
                          data-copy={raw ?? ""}
                          data-missing={raw === null || raw === ""}
                          onFocus={(e) => {
                            setFocus({ id: row.id, key: k });
                            const v = e.currentTarget.querySelector<HTMLElement>("[data-value]");
                            if (v) clipped(v);
                          }}
                        >
                          {field ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              className={ui.cell}
                              tabIndex={-1}
                              disabled={disabled}
                              aria-label={"Edit " + name + " for " + who + ", " + text}
                              onClick={() => edit({ field, rows: [row], columns })}
                            >
                              {node}
                            </Button>
                          ) : col === "name" ? (
                            <Link tabIndex={-1} href={target} prefetch={false}>
                              {node}
                            </Link>
                          ) : (
                            node
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
        </tbody>
      </table>
    </div>
  );
}
