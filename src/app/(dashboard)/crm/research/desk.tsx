"use client";

import Link from "next/link";
import { useEffect, useState, useRef } from "react";
import { Button } from "@/components/ui/button";
import { usd } from "@/lib/sales/amount";
import { api, readable, useData, type Page } from "../views/client";
import { Panel, Problem } from "../views/panel";
import { reconcileRows, usesProof } from "@/lib/sales/workbook/exchange";
import type { Row } from "@/lib/sales/workbook/contract";
import { Grid, type Names } from "./grid";
import { Editor } from "./editor";
import { Records, FileInputs, baseColumns } from "./records";
import { Detail } from "./detail";
import { Confirm, Queue } from "./authorize";
import { History, Revisions, Archive } from "./history";
import {
  audience,
  bookUrl,
  mayEdit,
  pin,
  plural,
  time,
  type EditorData,
  type Saved,
  type Calculation,
} from "./shared";
import ui from "./workbook.module.css";

type Overlay =
  | "records"
  | "inputs"
  | "edit"
  | "copy"
  | "review"
  | "queue"
  | "capture"
  | "versions"
  | "archive"
  | { row: string }
  | { history: true; id?: string }
  | { restore: Saved["version"] };
type Props = EditorData & { initial: Row[]; reload: () => void; openBook: (id: string, rows: Row[]) => void };
export function Desk({ book: source, session, kind, catalog, initial, version, reload, openBook }: Props) {
  const [current, setCurrent] = useState(source);
  const [waiting, waitFor] = useState<number>();
  const [overlay, open] = useState<Overlay>();
  const [more, toggle] = useState(false);
  const [rows, setRows] = useState<Row[]>(initial);
  const [notice, say] = useState("");
  const [failure, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, present] = useState<{ calculation: Calculation; at: Date; revision: number }>();
  const [copied, setCopy] = useState<string>();
  const [lastRun, remember] = useState<string>();
  const inFlight = useRef<AbortController | null>(null);
  const same = source.revision === current.revision;
  const book = same ? source : current;
  const stale = !same || waiting !== undefined;
  const d = book.version.definition;
  const enriched = usesProof(d);
  const canEdit = mayEdit(session, book);
  const changes = rows.some((r) => !!r.inputs?.length || !!r.operationId);
  useEffect(() => {
    function before(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    if (changes) window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [changes]);
  useEffect(() => () => inFlight.current?.abort(), []);
  const data = useData<Page>(session, rows.length && !book.archived ? "query/v2" : undefined, version, {
    query: { schemaVersion: 2, kind },
    columns: baseColumns(kind),
    ids: rows.map((r) => r.id),
    take: 50,
  });
  const names: Names = new Map(
    (data.value?.rows ?? []).map((r) => [
      r.id,
      {
        name: String(r.cells[0] ?? "Unnamed record"),
        identity: r.cells.slice(1).filter(Boolean).join(" / "),
      },
    ]),
  );
  const missing = data.value ? rows.length - names.size : 0;
  const locked = !!(busy || stale || missing || data.error || !data.value);
  const result = !stale && outcome?.revision === book.revision ? outcome.calculation : undefined;
  const expiry = result?.validUntil;
  useEffect(() => {
    if (!expiry) return;
    const timer = window.setTimeout(
      () => {
        present(undefined);
        open((v) => (v === "review" || v === "capture" || v === "queue" ? undefined : v));
        say("Evidence expired. Check for recent receipts and calculate again.");
        remember(undefined);
      },
      Math.max(0, Date.parse(expiry) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiry]);
  useEffect(() => {
    if (!more) return;
    function close(e: KeyboardEvent) {
      if (e.key === "Escape") {
        toggle(false);
        document.getElementById("workbook-more")?.focus();
      }
    }
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [more]);
  const show = (v: Overlay) => {
    toggle(false);
    open(v);
  };
  const common = { session, kind, catalog, book, version };
  function change(next: Row[]) {
    setRows(next);
    say("");
    fail("");
    remember(undefined);
    setCopy(undefined);
    present(undefined);
  }
  function load(next: Row[]) {
    change(next);
    open(undefined);
    say(plural(next.length, "record") + " in this calculation.");
  }
  function adopt() {
    setCurrent(source);
    waitFor(undefined);
    change(reconcileRows(source.version.definition, rows));
    open(undefined);
    say(
      source.archived
        ? "Workbook archived."
        : "Opened revision " + source.revision + ". Check your inputs before calculating.",
    );
  }
  function saved(id: string, revision: number) {
    open(undefined);
    if (id !== book.id) {
      if (changes) {
        say("Copy saved. Inputs are still in the original tab.");
        remember(undefined);
        setCopy(id);
        return;
      }
      openBook(id, rows);
      return;
    }
    waitFor(revision);
    reload();
    present(undefined);
  }
  function completed(message: string, id?: string) {
    open(undefined);
    setCopy(undefined);
    say(message);
    remember(id);
    reload();
    fail("");
    if (overlay === "review" || overlay === "queue") present(undefined);
  }
  async function run(reuse = false) {
    if (locked || inFlight.current) return;
    const abort = (inFlight.current = new AbortController());
    setBusy(true);
    say("");
    setCopy(undefined);
    fail("");
    remember(undefined);
    try {
      const calculation = await api<Calculation>(
        session,
        "workbooks/preview",
        "POST",
        { workbook: pin(book), rows, ...(reuse && { reuse: true }) },
        abort.signal,
      );
      if (abort.signal.aborted) return;
      if (reuse) {
        let count = 0;
        const pinned = rows.map((r, i) => {
          const found = calculation.rows[i].receipt;
          if (!found || r.operationId) return r;
          count++;
          return { ...r, operationId: found.operationId };
        });
        setRows(pinned);
        say(
          count ? plural(count, "matching receipt") + " attached." : "No additional matching receipts found.",
        );
      }
      present({ calculation, at: new Date(), revision: book.revision });
    } catch (e) {
      if (!abort.signal.aborted) {
        fail(readable(e));
        present(undefined);
      }
    } finally {
      if (inFlight.current === abort) {
        inFlight.current = null;
        setBusy(false);
      }
    }
  }
  // Acknowledge our own save as soon as its exact revision arrives. A
  // concurrent edit or a change that drops typed inputs needs a decision.
  if (waiting === source.revision) {
    const next = reconcileRows(source.version.definition, rows);
    if (
      next.every(
        (r, i) => r.inputs?.length === rows[i].inputs?.length && r.operationId === rows[i].operationId,
      )
    )
      adopt();
  }
  const selected = overlay && typeof overlay === "object" ? overlay : undefined;
  const editRow = selected && "row" in selected ? rows.find((r) => r.id === selected.row) : undefined;
  const restore = selected && "restore" in selected ? selected.restore : undefined;
  const content = restore ?? book.version;
  const copy = overlay === "copy";
  const inputs = { ...common, rows, done: load };
  const history = selected && "history" in selected ? selected : undefined;
  const runData = result ? { ...common, rows, result, done: completed } : null;
  const menu = (
    <>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => show({ history: true })}>
        Run history
      </Button>
      <Button size="sm" variant="ghost" onClick={() => show("versions")}>
        Revisions
      </Button>
      {!book.archived && (
        <Button size="sm" variant="ghost" onClick={() => show("copy")}>
          Save a copy
        </Button>
      )}
      {canEdit && (
        <Button size="sm" variant="ghost" onClick={() => show("archive")}>
          {book.archived ? "Restore" : "Archive"}
        </Button>
      )}
    </>
  );
  return (
    <div className={ui.stack}>
      <header className={ui.apart}>
        <div className={ui.line}>
          <Link className={ui.link} href={bookUrl(kind)}>
            Workbooks
          </Link>
          <span aria-hidden>/</span>
          <h1>{book.name}</h1>
          <span className={ui.meta}>
            {audience(book)} · Revision {book.revision}
            {book.archived ? " · Archived" : ""}
          </span>
        </div>
        <div className={ui.line}>
          {canEdit && !book.archived && (
            <Button size="sm" variant="outline" disabled={stale || busy} onClick={() => show("edit")}>
              Edit workbook
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || stale}
            aria-expanded={more}
            id="workbook-more"
            aria-controls="workbook-menu"
            onClick={() => toggle(!more)}
          >
            More
          </Button>
        </div>
      </header>
      {more && (
        <div id="workbook-menu" className={ui.line}>
          {menu}
        </div>
      )}
      {stale && (
        <div className={ui.banner} role="status">
          {waiting && source.revision < waiting ? (
            <>
              <p>Waiting for revision {waiting}.</p>
              <Button variant="outline" size="sm" onClick={reload}>
                Refresh
              </Button>
            </>
          ) : (
            <>
              <p>
                Revision {source.revision} is available. Only inputs with a matching key and type are kept.
              </p>
              <Button size="sm" onClick={adopt}>
                Open revision {source.revision}
              </Button>
            </>
          )}
        </div>
      )}
      {book.archived ? (
        <p>New calculations are stopped. You can still inspect this workbook and its history.</p>
      ) : (
        <>
          <div className={ui.bar}>
            <div className={ui.line}>
              <Button
                size="sm"
                variant={rows.length ? "outline" : "default"}
                disabled={stale || busy}
                onClick={() => show("records")}
              >
                {rows.length ? "Change records" : "Choose records"}
              </Button>
              <Button size="sm" variant="ghost" disabled={stale || busy} onClick={() => show("inputs")}>
                Import inputs
              </Button>
              {enriched && session.admin && rows.length > 0 && (
                <Button size="sm" variant="outline" disabled={locked} onClick={() => run(true)}>
                  Find evidence
                </Button>
              )}
            </div>
            <div className={ui.line}>
              <span className={ui.meta}>
                {plural(rows.length, "row")} · {plural(d.columns.length, "column")}
              </span>
              {rows.length > 0 && (
                <Button size="sm" disabled={locked} onClick={() => run()}>
                  {busy ? "Calculating..." : "Calculate"}
                </Button>
              )}
            </div>
          </div>
          {enriched && (
            <p className={ui.hint}>
              {session.admin
                ? "Find evidence checks recent Treg receipts at no cost. Inspect a record to choose an operation."
                : "An admin can attach Treg evidence in this workspace."}
              {book.visibility === "WORKSPACE" &&
                " " + usd(d.maxCostMicros - book.queuedMicros) + " available for lookup plans."}
            </p>
          )}
          {!!notice && (
            <div role="status" className={ui.line}>
              {notice}
              {copied && (
                <Link
                  className={ui.link}
                  href={bookUrl(
                    kind,
                    copied,
                    rows.map((r) => r.id),
                  )}
                  target="_blank"
                >
                  Open copy in a new tab
                </Link>
              )}
              {lastRun && (
                <Button size="sm" variant="outline" onClick={() => show({ history: true, id: lastRun })}>
                  View run
                </Button>
              )}
            </div>
          )}
          <Problem
            text={
              failure ||
              data.error ||
              (missing
                ? plural(missing, "record") + " unavailable. Remove missing rows before calculating."
                : "")
            }
          />
          {!!missing && (
            <div>
              <Button variant="outline" size="sm" onClick={() => change(rows.filter((r) => names.has(r.id)))}>
                Remove unavailable rows
              </Button>
            </div>
          )}
          {!rows.length ? (
            <div className={ui.empty}>
              <strong>Choose {kind === "company" ? "companies" : "contacts"} to calculate</strong>
              <p>
                Bring up to 50 CRM records into this workbook. Inputs stay in this tab. Download a template
                with current inputs before leaving.
              </p>
              <ol className={ui.definition}>
                {d.columns.map((c) => (
                  <li key={c.id}>
                    <strong>{c.label}</strong>
                    <span>
                      {c.kind === "enrichment"
                        ? "Treg"
                        : c.kind === "crm"
                          ? "CRM"
                          : c.kind === "input"
                            ? "Input"
                            : "Formula"}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          ) : !data.value ? (
            <p role="status">{data.busy ? "Loading records..." : "Records unavailable."}</p>
          ) : (
            <>
              <Grid
                key={book.revision}
                {...common}
                rows={rows}
                names={names}
                result={result}
                change={change}
                disabled={busy || stale}
                details={(id) => show({ row: id })}
              />
              {result && outcome ? (
                <div className={ui.result}>
                  <div className={ui.apart}>
                    <div className={ui.line}>
                      <strong>{plural(result.summary.changes, "proposed update")}</strong>
                      <span>
                        {result.summary.missing} blank · {result.summary.blocked} with errors ·{" "}
                        {result.summary.verified} verified
                      </span>
                    </div>
                    <div className={ui.line}>
                      <Button size="sm" variant="outline" disabled={locked} onClick={() => show("capture")}>
                        Record run
                      </Button>
                      {enriched &&
                        session.admin &&
                        book.visibility === "WORKSPACE" &&
                        d.maxCostMicros > 0 && (
                          <Button size="sm" variant="outline" disabled={locked} onClick={() => show("queue")}>
                            Plan lookups
                          </Button>
                        )}
                      {session.admin && result.canApply && (
                        <Button size="sm" disabled={locked} onClick={() => show("review")}>
                          Review updates
                        </Button>
                      )}
                    </div>
                  </div>
                  {result.summary.blocked > 0 ? (
                    <p role="status">
                      Resolve all errors before updating CRM fields. Select a record to inspect its values.
                    </p>
                  ) : !session.admin && result.summary.changes > 0 ? (
                    <p>A workspace admin can apply reviewed changes.</p>
                  ) : null}
                  <span className={ui.meta}>
                    Calculated {time(outcome.at)} · No charge
                    {result.validUntil ? " · Evidence valid until " + time(result.validUntil) : ""}
                  </span>
                </div>
              ) : (
                <p className={ui.hint}>
                  Select a record to inspect or remove it. Inputs stay in this tab until you leave. Calculate
                  to preview all changes.
                </p>
              )}
            </>
          )}
        </>
      )}
      {overlay && (
        <Panel close={() => open(undefined)}>
          {stale ? (
            <>
              <Problem text="This revision changed. Close the panel and open the latest revision." />
            </>
          ) : (
            <>
              {(overlay === "edit" || copy || restore) && (
                <Editor
                  {...common}
                  copy={copy}
                  initial={{
                    name: copy ? ("Copy of " + content.name).slice(0, 80) : content.name,
                    definition: content.definition,
                    visibility: copy ? "PRIVATE" : book.visibility === "PRIVATE" ? "PRIVATE" : "WORKSPACE",
                  }}
                  done={saved}
                />
              )}
              {overlay === "archive" && (
                <Archive {...common} done={() => saved(book.id, book.revision + 1)} />
              )}
              {overlay === "versions" && <Revisions {...common} restore={(v) => open({ restore: v })} />}
              {history && <History {...common} initial={history.id} load={load} />}
              {overlay === "records" && <Records {...inputs} />}
              {overlay === "inputs" && <FileInputs {...inputs} />}
              {editRow && (
                <Detail
                  {...common}
                  row={editRow}
                  info={names.get(editRow.id)}
                  result={result}
                  done={(row) =>
                    load(
                      row
                        ? rows.map((x) => (x.id === row.id ? row : x))
                        : rows.filter((x) => x.id !== editRow.id),
                    )
                  }
                />
              )}
              {runData && (overlay === "capture" || overlay === "review") && (
                <Confirm {...runData} apply={overlay === "review"} />
              )}
              {runData && overlay === "queue" && <Queue {...runData} />}
            </>
          )}
        </Panel>
      )}
    </div>
  );
}
