"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { usd } from "@/lib/sales/amount";
import { reasons, type Issue } from "@/lib/sales/workbook/formula";
import type { Row } from "@/lib/sales/workbook/contract";
import { useData, recordLink, useWrite } from "../views/client";
import { Contents, Problem } from "../views/panel";
import { describe } from "./columns";
import {
  pin,
  workspaceLink,
  mayEdit,
  time,
  usePages,
  type EditorData,
  type Books,
  type Saved,
  type Versions,
  type Runs,
} from "./shared";
import ui from "./workbook.module.css";

export function Archive({ book, session, done }: EditorData & { done: () => void }) {
  const writer = useWrite(session);
  async function submit() {
    const answer = await writer.submit("workbooks/archive", "POST", {
      ...pin(book),
      archived: !book.archived,
    });
    if (answer) done();
  }
  const name = book.archived ? "Restore" : "Archive";
  return (
    <Contents title={name + " workbook"} subtitle={book.name + " / Revision " + book.revision}>
      <fieldset className={ui.stack} disabled={writer.busy} aria-busy={writer.busy}>
        <p>
          {book.archived
            ? "Make this workbook available again. Review any custom field changes before calculating."
            : "Hide this workbook from active lists and stop new calculations. Existing history and completed charges remain. Pending tasks cannot reserve new funds against this revision."}
        </p>
        <Problem text={writer.error} />
        <div>
          <Button onClick={submit} variant={book.archived ? "default" : "destructive"}>
            {writer.busy ? "Saving..." : name + " workbook"}
          </Button>
        </div>
      </fieldset>
    </Contents>
  );
}
export function Revisions({
  book,
  session,
  version,
  kind,
  catalog,
  restore,
}: EditorData & { restore: (v: Saved["version"]) => void }) {
  const [number, choose] = useState<number>();
  const pages = usePages<number>();
  const history = useData<Versions>(session, number ? undefined : "workbooks/versions", version, {
    id: book.id,
    before: pages.value,
  });
  const saved = useData<Books>(session, number ? "workbooks/list" : undefined, version, {
    kind,
    id: book.id,
    revision: number,
  });
  const entry = saved.value?.items[0]?.version;
  return (
    <Contents
      title="Revision history"
      subtitle="Inspect an earlier definition or use it as the starting point for a new revision."
    >
      <Problem text={history.error || saved.error} />
      {(history.busy || saved.busy) && <p role="status">Loading revisions...</p>}
      {number ? (
        <>
          <div>
            <Button size="sm" variant="outline" onClick={() => choose(undefined)}>
              All revisions
            </Button>
          </div>
          {entry && (
            <>
              <h3>
                {entry.name} / Revision {entry.revision}
              </h3>
              <p>
                {time(entry.createdAt)} · {entry.actor} · {usd(entry.definition.maxCostMicros)} research limit
              </p>
              <ul className={ui.block}>
                {entry.definition.columns.map((c) => (
                  <li className={ui.entry} key={c.id}>
                    <strong>{c.label}</strong>
                    <span>{describe(c, entry.definition.columns, catalog)}</span>
                    {c.target && (
                      <p>
                        Destination {catalog.get(c.target.fieldId)?.label ?? "unavailable"} / Field revision{" "}
                        {c.target.definitionRevision}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
              {number !== book.revision && !book.archived && mayEdit(session, book) && (
                <div>
                  <Button onClick={() => restore(entry)}>Use this revision</Button>
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <ol className={ui.block}>
            {history.value?.items.map((v) => (
              <li key={v.revision} className={ui.entry}>
                <strong>{v.name}</strong>
                <p>
                  {v.actor} · {time(v.createdAt)}
                  {v.archived ? " · Archived" : ""}
                </p>
                <div>
                  <Button variant="outline" size="sm" onClick={() => choose(v.revision)}>
                    Revision {v.revision}
                  </Button>
                </div>
              </li>
            ))}
          </ol>
          {pages.pager(history.value?.next, history.busy)}
        </>
      )}
    </Contents>
  );
}

function summary(run: Runs["items"][number]) {
  const s = run.summary as Record<string, number>;
  if (run.action === "QUEUE") return s.lookups + " queued · " + usd(s.maximumMicros) + " maximum";
  return (
    s.rows +
    " rows · " +
    s.changes +
    (run.action === "APPLY" ? " applied" : " proposed") +
    " · " +
    s.blocked +
    " with issues"
  );
}
export function History({
  book,
  kind,
  session,
  version,
  initial,
  load,
}: EditorData & { initial?: string; load: (v: Row[]) => void }) {
  const [runId, choose] = useState(initial);
  const pages = usePages<string>();
  const records = useData<Runs>(
    session,
    "workbooks/runs",
    version,
    runId ? { id: book.id, runId } : { id: book.id, before: pages.value },
  );
  const run = runId ? records.value?.items[0] : undefined;
  const rows = run?.rows ?? [];
  const selection = rows.map((r) => {
    const operationId = r.receipt?.operationId ?? r.trail.operationId;
    return { id: r.recordId, ...(session.admin && typeof operationId === "string" && { operationId }) };
  });
  return (
    <Contents
      title="Run history"
      subtitle="Source values and row inputs are excluded from the log. Each calculation uses current CRM values."
    >
      <Problem text={records.error} />
      {records.busy && <p role="status">Loading history...</p>}
      {runId ? (
        <>
          <div>
            <Button size="sm" variant="outline" onClick={() => choose(undefined)}>
              All runs
            </Button>
          </div>
          {run && (
            <>
              <h3>{summary(run)}</h3>
              <p>
                Revision {run.revision} · {time(run.createdAt)} · {run.actor}
              </p>
              {selection.length > 0 && run.revision === book.revision && !book.archived && (
                <>
                  <p>
                    Replace the working set with these CRM IDs and available receipts. Unsaved inputs will be
                    cleared.
                  </p>
                  <div>
                    <Button variant="outline" onClick={() => load(selection)}>
                      Load run records
                    </Button>
                  </div>
                </>
              )}
              {!selection.length && <p>The original records are no longer available.</p>}
              <ol className={ui.block}>
                {rows.map((r, i) => {
                  const issues = (r.trail.outcomes ?? []) as { column: string; issue: Issue }[];
                  const reads = (r.trail.reads ?? []) as { fieldId: string; revision: number }[];
                  const targets = (r.trail.targets ?? []) as {
                    fieldId: string;
                    revision: number;
                    changed: boolean;
                  }[];
                  const receipt = selection[i].operationId;
                  return (
                    <li className={ui.entry} key={r.recordId}>
                      <Link className={ui.link} href={recordLink(kind, r.recordId)}>
                        Record {i + 1} / {r.recordId.slice(0, 8)}
                      </Link>
                      {r.projectId && r.taskId && (
                        <Link className={ui.link} href={workspaceLink(r.projectId, r.taskId)}>
                          Open task / {r.task?.state}
                        </Link>
                      )}
                      {receipt && (
                        <Link
                          className={ui.link}
                          href={"/sales?view=research&request=" + encodeURIComponent(receipt)}
                        >
                          Receipt {receipt.slice(0, 8)}
                        </Link>
                      )}
                      {r.receipt && <p>Review until {time(r.receipt.validUntil)}</p>}
                      {reads.map((v, j) => (
                        <p key={j}>
                          Source {v.fieldId.slice(0, 8)} / Revision {v.revision}
                        </p>
                      ))}
                      {targets.map((v) => (
                        <p key={v.fieldId}>
                          Field {v.fieldId.slice(0, 8)} / Revision {v.revision}{" "}
                          {v.changed ? (run.action === "APPLY" ? "updated" : "proposed") : "unchanged"}
                        </p>
                      ))}
                      {issues.map((v) => (
                        <p key={v.column}>
                          {v.column} / {reasons[v.issue]}
                        </p>
                      ))}
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </>
      ) : (
        <>
          {!records.busy && records.value && !records.value.items.length && <p>No runs recorded yet.</p>}
          <ol className={ui.block}>
            {records.value?.items.map((r) => (
              <li key={r.id} className={ui.entry}>
                <strong>{summary(r)}</strong>
                <p>
                  Revision {r.revision} · {time(r.createdAt)} · {r.actor}
                </p>
                <div>
                  <Button size="sm" variant="outline" onClick={() => choose(r.id)}>
                    Inspect run
                  </Button>
                </div>
              </li>
            ))}
          </ol>
          {pages.pager(records.value?.next, records.busy)}
        </>
      )}
    </Contents>
  );
}
