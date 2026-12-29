"use client";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { titles, type Change, type Kind } from "@/lib/sales/records/contract";
import { display, normalize } from "@/lib/sales/records/normalize";
import type { cellHistory } from "@/lib/sales/records/values";
import { Contents, Problem, ValueControl } from "./panel";
import { columnKey, recordLink, readable, useData, useWrite, type Session, type Page } from "./client";
import type { Edit } from "./record-grid";
import ui from "./views.module.css";

type Props = { session: Session; selection: Edit; done: (message: string) => void };
export function CellEditor({ session, selection, done }: Props) {
  const { field, columns, rows } = selection;
  const { valueType, options, fieldId, recordKind: kind } = field;
  const index = columns.findIndex((c) => columnKey(c) === fieldId);
  const cells = rows.map((r) => {
    const v = r.cells[index];
    if (!Array.isArray(v)) throw new Error("Select a visible custom column.");
    return { id: r.id, value: v[0], revision: v[1] };
  });
  const previous = cells[0];
  const bulk = cells.length > 1;
  const [value, update] = useState((!bulk && previous.value) || "");
  const [clearing, clear] = useState(false);
  const [review, confirm] = useState<string | null | undefined>();
  const { busy, submit, error, setError } = useWrite(session);
  const targets = useData<Page>(session, "query/v2", "", {
    query: { schemaVersion: 2, kind },
    columns: kind === "contact" ? ["name", "company", "email"] : ["name", "domain"],
    ids: cells.map((c) => c.id),
    take: 50,
  });
  const current = new Map(targets.value?.rows.map((t) => [t.id, t.cells.filter(Boolean).join(" · ")]));
  const all = targets.current && cells.every((cell) => current.has(cell.id));
  function draft(v: string | null) {
    clear(v === null);
    update(v ?? "");
    confirm(undefined);
    setError("");
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!all || busy) return;
    setError("");
    const col = columns[index];
    if (typeof col === "string" || col.definitionRevision !== field.revision || field.archived) {
      setError("The field changed. Reload your view before editing.");
      return;
    }
    try {
      if (!clearing && valueType === "BOOLEAN" && value !== "true" && value !== "false")
        throw new Error("Choose yes or no.");
      const next = clearing
        ? null
        : normalize(field, { type: valueType, value: valueType === "BOOLEAN" ? value === "true" : value });
      if (next === previous.value && !bulk) {
        setError("Choose a different value first.");
        return;
      }
      if ((bulk || clearing || next === "") && review === undefined) {
        confirm(next);
        return;
      }
      if (review !== undefined && review !== next) {
        confirm(undefined);
        return;
      }
      const changes: Change[] = cells
        .filter((c) => c.value !== next)
        .map((c) => ({
          field: { fieldId, definitionRevision: field.revision },
          record: { kind, id: c.id },
          expectedValueRevision: c.revision,
          operation:
            next === null
              ? { kind: "CLEAR" }
              : {
                  kind: "SET",
                  value: { type: valueType, value: valueType === "BOOLEAN" ? next === "true" : next },
                },
        }));
      if (!changes.length) {
        setError("All selected cells already have this value.");
        return;
      }
      const result = await submit("field-values", "POST", { schemaVersion: 1, changes });
      if (result) done((result.updated ?? 0) === 1 ? "Value saved." : result.updated + " values saved.");
    } catch (err) {
      setError(readable(err));
    }
  }
  const oldLabel = (v: string | null) => display(valueType, v, options);
  return (
    <Contents title={field.label} subtitle={titles[valueType] + " · Field revision " + field.revision}>
      {field.description && <p>{field.description}</p>}
      <Problem text={targets.error} />
      <div className={ui.stack}>
        <h3>{bulk ? cells.length + " selected records" : "Current value"}</h3>
        <ul className={bulk ? ui.targets + " " + ui.list : ui.list}>
          {cells.map((c) => (
            <li key={c.id}>
              <Link className={ui.under} href={recordLink(kind, c.id)}>
                {current.get(c.id) || c.id}
              </Link>
              <strong className={ui.wrapped}>{oldLabel(c.value)}</strong>
              <small>Revision {c.revision}</small>
            </li>
          ))}
        </ul>
        {!targets.busy && !targets.error && !all && (
          <Problem text="One or more records changed. Refresh before editing." />
        )}
      </div>
      <form onSubmit={save}>
        <fieldset className={ui.stack} aria-busy={busy} disabled={busy}>
          <label>
            Action
            <select
              value={clearing ? "clear" : "set"}
              onChange={(e) => draft(e.target.value === "clear" ? null : "")}
            >
              <option value="set">Set value</option>
              <option value="clear">Clear value</option>
            </select>
          </label>
          {!clearing && (
            <ValueControl type={valueType} options={options} raw={value} update={draft} name="New value" />
          )}
          {review !== undefined && (
            <div className={ui.confirm} role="status">
              <p>
                {review === null
                  ? "Clear the value"
                  : review === ""
                    ? "Save empty text"
                    : "Set the value to “" + oldLabel(review) + "”"}
                {cells.length === 1
                  ? " for this record?"
                  : " for " +
                    cells.filter((c) => c.value !== review).length +
                    " of " +
                    cells.length +
                    " selected records?"}
              </p>
              <p>Unchanged cells are skipped. If any edited value has changed, the whole batch stops.</p>
            </div>
          )}
          <Problem text={error} />
          <div className={ui.inline}>
            <Button size="sm" type="submit" disabled={!all}>
              {busy
                ? "Saving"
                : review !== undefined
                  ? "Confirm changes"
                  : clearing || bulk || value === ""
                    ? "Review changes"
                    : "Save value"}
            </Button>
            {review !== undefined && (
              <Button size="sm" variant="outline" type="button" onClick={() => confirm(undefined)}>
                Go back
              </Button>
            )}
          </div>
        </fieldset>
      </form>
      {!bulk && (
        <History session={session} id={previous.id} kind={kind} fieldId={fieldId} pick={draft} busy={busy} />
      )}
    </Contents>
  );
}

type HistoryData = Awaited<ReturnType<typeof cellHistory>>;
function History({
  session,
  id,
  kind,
  fieldId,
  pick,
  busy,
}: {
  session: Session;
  id: string;
  kind: Kind;
  fieldId: string;
  pick: (v: string | null) => void;
  busy: boolean;
}) {
  const [old, page] = useState<number[]>([]);
  const path =
    "field-history?" +
    new URLSearchParams({
      record: JSON.stringify({ kind, id }),
      fieldId,
      ...(old.length && { before: String(old.at(-1)) }),
    });
  const { value, error } = useData<HistoryData>(session, path);
  return (
    <section className={ui.section}>
      <h3>Value history</h3>
      <Problem text={error} />
      {!value && !error && <p>Loading history</p>}
      {value?.items.length === 0 && <p>No values recorded.</p>}
      <ol className={ui.list}>
        {value?.items.map((h) => (
          <li key={h.revision}>
            <strong className={ui.wrapped}>{h.option ?? display(h.type, h.value)}</strong>
            <div>
              {h.label} · Value {h.revision} · Field {h.definitionRevision}
            </div>
            <small>
              {h.actor} ·{" "}
              {h.source === "workbook"
                ? "Workbook"
                : h.source === "csv"
                  ? "CSV"
                  : h.source === "agent"
                    ? "Agent edit"
                    : "Manual edit"}{" "}
              · {new Date(h.createdAt).toLocaleString()}
            </small>
            <div className={ui.inline}>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  pick(h.value);
                  document.querySelector<HTMLElement>('[data-slot="sheet-body"] form select')?.focus();
                }}
              >
                Use this value
              </Button>
            </div>
          </li>
        ))}
      </ol>
      <div className={ui.inline}>
        {old.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => page(old.slice(0, -1))}>
            Newer
          </Button>
        )}
        {value?.next && (
          <Button size="sm" variant="outline" onClick={() => page([...old, value.next!])}>
            Older
          </Button>
        )}
      </div>
    </section>
  );
}
