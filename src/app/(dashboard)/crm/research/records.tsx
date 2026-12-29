"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Choice } from "@/components/ui/choice";
import { maxRows, type Row } from "@/lib/sales/workbook/contract";
import { inputs, fromCsv, template, usesProof } from "@/lib/sales/workbook/exchange";
import { maxBytes } from "@/lib/sales/records/file";
import { useData, viewLink, readable, type Page, type View } from "../views/client";
import { Contents, Problem, Check } from "../views/panel";
import { downloadCSV, plural, usePages, type EditorData } from "./shared";
import ui from "./workbook.module.css";

type Props = EditorData & { rows: Row[]; done: (rows: Row[]) => void };
export const baseColumns = (k: Props["kind"]) =>
  k === "contact" ? ["name", "email", "company"] : ["name", "domain"];
export function Records({ kind, session, version, rows, done }: Props) {
  const pages = usePages<string>();
  const views = usePages<string>();
  const [selected, pick] = useState(() => new Set(rows.map((r) => r.id)));
  const [phrase, write] = useState("");
  const [applied, search] = useState("");
  const [viewId, show] = useState("");
  const [notice, say] = useState("");
  const source = useData<{ items: View[]; next?: string }>(
    session,
    "views?kind=" + kind + "&take=50" + (views.value ? "&before=" + views.value : ""),
    version,
  );
  const catalog = source.value?.items ?? [];
  const active = catalog.find((v) => v.id === viewId);
  const content = useData<{ items: View[] }>(
    session,
    active ? "views?kind=" + kind + "&id=" + active.id : undefined,
    version,
  );
  const saved = content.value?.items[0];
  const definition = saved?.content?.definition;
  const paused = !!viewId && (!definition || !active || active.stale || active.revision !== saved?.revision);
  const query = definition
    ? { ...definition, ...(applied ? { search: applied } : {}) }
    : { kind, schemaVersion: 2, ...(applied ? { search: applied } : {}) };
  const records = useData<Page>(session, paused ? undefined : "query/v2", version, {
    query,
    columns: baseColumns(kind),
    take: 25,
    cursor: pages.value,
  });
  const page = records.value;
  function apply(e: FormEvent) {
    e.preventDefault();
    search(phrase.trim());
    pages.reset();
  }
  function include(ids: string[], add: boolean) {
    const next = new Set(selected);
    for (const id of ids)
      if (add) next.add(id);
      else next.delete(id);
    if (next.size > maxRows) return say("Choose up to 50 records in this batch.");
    say("");
    pick(next);
  }
  function finish() {
    const byId = new Map(rows.map((r) => [r.id, r]));
    done([...selected].map((id) => byId.get(id) ?? { id }));
  }
  const removed = rows.filter((r) => !selected.has(r.id)).length;
  const all = !!page?.rows.length && page.rows.every((r) => selected.has(r.id));
  return (
    <Contents
      title="Choose records"
      subtitle="Selections follow you across pages. Add up to 50 records per calculation."
    >
      <div data-transient className={ui.stack}>
        <Choice
          label="CRM view"
          value={viewId}
          options={[
            { label: kind === "contact" ? "All contacts" : "All companies", value: "" },
            ...catalog.map((v) => ({
              label: v.name + (v.stale ? " (needs review)" : ""),
              value: v.id,
              disabled: v.stale,
            })),
          ]}
          onChange={(id) => {
            show(id);
            search("");
            write("");
            pages.reset();
          }}
        />
        {views.pager(source.value?.next, source.busy)}
        {active && (
          <p>
            Using the current filters from {active.name}.{" "}
            {definition?.search ? "A new search replaces the saved search text for this selection." : ""}
          </p>
        )}
        {viewId && !active && !source.busy && (
          <p>Choose a view on this page or return to the previous page.</p>
        )}
        <form className={ui.search} onSubmit={apply}>
          <Input
            placeholder={definition?.search || "Search records"}
            aria-label="Search records"
            value={phrase}
            maxLength={120}
            onChange={(e) => write(e.target.value)}
          />
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        <div className={ui.apart}>
          <strong role="status">{selected.size} selected</strong>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              pick(new Set());
              say("");
            }}
          >
            Clear selection
          </Button>
        </div>
        <Problem text={notice || records.error || source.error || content.error} />
        {records.busy && <p role="status">Loading records...</p>}
        {page?.rows.length === 0 && (
          <p>
            No matching records.{" "}
            <Link className={ui.link} href={viewLink(kind)}>
              Open CRM views
            </Link>
          </p>
        )}
        {page && page.rows.length > 0 && (
          <>
            <Check
              id="pick-page"
              checked={all}
              onChange={(on) =>
                include(
                  page.rows.map((x) => x.id),
                  on,
                )
              }
            >
              Select this page
            </Check>
            <ol className={ui.pickList}>
              {page.rows.map((row) => (
                <li key={row.id}>
                  <Check
                    id={"choose-" + row.id}
                    checked={selected.has(row.id)}
                    onChange={(on) => include([row.id], on)}
                  >
                    <strong>{row.cells[0] || "Unnamed record"}</strong>
                    <span>{row.cells.slice(1).filter(Boolean).join(" / ") || row.id}</span>
                  </Check>
                </li>
              ))}
            </ol>
          </>
        )}
        {pages.pager(page?.next, records.busy)}
      </div>
      {removed > 0 && (
        <p role="alert">
          {plural(removed, "row")} will be removed from this calculation, including unsaved inputs.
        </p>
      )}
      <div className={ui.line}>
        <Button type="button" disabled={!selected.size && !rows.length} onClick={finish}>
          {selected.size ? "Use " + plural(selected.size, "record") : "Remove all rows"}
        </Button>
      </div>
    </Contents>
  );
}

export function FileInputs({ book, rows, session, kind, done }: Props) {
  const [csv, change] = useState("");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const d = book.version.definition;
  const cols = inputs(d);
  let next: Row[] | undefined,
    message = "";
  if (csv)
    try {
      next = fromCsv(d, csv);
    } catch (e) {
      message = readable(e);
    }
  const results = useData<Page>(session, next ? "query/v2" : undefined, "", {
    query: { schemaVersion: 2, kind },
    columns: baseColumns(kind),
    ids: next?.map((r) => r.id),
    take: 50,
  });
  const names = new Map(results.value?.rows.map((r) => [r.id, r.cells.filter(Boolean).join(" / ")]));
  const missing = next && results.value ? next.filter((x) => !names.has(x.id)).length : 0;
  async function read(file?: File) {
    change("");
    fail("");
    if (!file) return;
    if (file.size > maxBytes) return fail("Choose a CSV up to 512 KB.");
    wait(true);
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (!text.trim()) throw Error();
      change(text);
    } catch {
      fail("Choose a nonempty UTF-8 CSV file.");
    } finally {
      wait(false);
    }
  }
  return (
    <Contents title="Import workbook inputs" subtitle="Replace this working set. CRM records stay unchanged.">
      <p>
        Use the exact id column.{" "}
        {cols.length ? "Input keys are " + cols.map((c) => c.id).join(", ") + ". " : ""}
        {usesProof(d) ? "Use receipt for an existing Treg operation ID. " : ""}Use true or false for yes or no
        fields. Leave missing cells blank.
      </p>
      <div className={ui.line}>
        <Button variant="outline" size="sm" onClick={() => downloadCSV("workbook-inputs", template(d, rows))}>
          Download input template
        </Button>
      </div>
      <p>The template includes the current IDs and inputs. Spreadsheet formulas in text are escaped.</p>
      <label className={ui.field}>
        CSV file
        <Input
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(e) => void read(e.target.files?.[0])}
        />
      </label>
      <Problem
        text={
          error ||
          message ||
          results.error ||
          (missing ? "Some CRM records are unavailable in this workspace." : "")
        }
      />
      {(busy || results.busy) && <p role="status">Checking the file...</p>}
      {next && !missing && results.value && (
        <>
          <h3>Review {plural(next.length, "row")}</h3>
          <ul className={ui.block}>
            {next.map((row) => (
              <li className={ui.entry} key={row.id}>
                <strong>{names.get(row.id) || row.id}</strong>
                {row.inputs?.map((v) => (
                  <p key={v.column}>
                    {v.column} = {String(v.value)}
                  </p>
                ))}
                {row.operationId && <p>Receipt {row.operationId}</p>}
              </li>
            ))}
          </ul>
          {rows.length > 0 && (
            <p>Replacing the working set discards inputs for {plural(rows.length, "existing row")}.</p>
          )}
          <div>
            <Button onClick={() => done(next!)}>Use file inputs</Button>
          </div>
        </>
      )}
    </Contents>
  );
}
