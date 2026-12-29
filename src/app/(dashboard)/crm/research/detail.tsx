"use client";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Choice } from "@/components/ui/choice";
import { usd } from "@/lib/sales/amount";
import { display } from "@/lib/sales/records/normalize";
import { row as rowSchema, type Row } from "@/lib/sales/workbook/contract";
import { reasons } from "@/lib/sales/workbook/formula";
import { usesProof, changeInput } from "@/lib/sales/workbook/exchange";
import { recordLink, useData } from "../views/client";
import { Contents, Problem } from "../views/panel";
import { Typed, time, usePages, type Calculation, type EditorData } from "./shared";
import { describe } from "./columns";
import type { RecordName } from "./grid";
import ui from "./workbook.module.css";

type Responses = {
  items: { id: string; operation: string; createdAt: Date; costMicros: number | null; state: string }[];
  next?: string | null;
};
type Props = EditorData & {
  row: Row;
  info?: RecordName;
  result?: Calculation;
  done: (row: Row | null) => void;
};
export function Detail({ session, book, kind, row, info, result, catalog, done }: Props) {
  const [entry, edit] = useState(row);
  const [remove, ask] = useState(false);
  const [error, fail] = useState("");
  const pages = usePages<string>();
  const d = book.version.definition;
  const active = result?.rows.find((r) => r.id === row.id);
  const proof = usesProof(d) && session.admin;
  const recent = useData<Responses>(
    session,
    proof ? "sales?view=history&state=matches" + (pages.value ? "&cursor=" + pages.value : "") : undefined,
  );
  const choices = (recent.value?.items ?? []).filter(
    (r) =>
      r.state === "settled" &&
      (kind === "company"
        ? r.operation === "treg.companies.enrich"
        : ["treg.people.enrich", "treg.people.search", "treg.people.email.find"].includes(r.operation)),
  );
  const same = JSON.stringify(entry) === JSON.stringify(row);
  function save() {
    const valid = rowSchema.safeParse(entry);
    if (!valid.success) return fail("Check each input and use an exact operation ID.");
    done(valid.data);
  }
  return (
    <Contents title={info?.name ?? "Record details"} subtitle={info?.identity || row.id}>
      <Link className={ui.link} href={recordLink(kind, row.id)} target="_blank">
        Open CRM record in a new tab
      </Link>
      <span className={ui.meta}>ID {row.id}</span>
      <ol className={ui.block}>
        {d.columns.map((c, i) => {
          const issue = active?.issues?.find((a) => a.column === c.id)?.issue;
          const type = result?.columns[i]?.type;
          return (
            <li key={c.id} className={ui.entry}>
              {c.kind === "input" ? (
                <Typed
                  label={c.label}
                  raw={String(entry.inputs?.find((v) => v.column === c.id)?.value ?? "")}
                  type={c.valueType}
                  change={(v) => edit(changeInput(entry, c, v))}
                />
              ) : (
                <strong>{c.label}</strong>
              )}
              <span className={ui.meta}>{describe(c, d.columns, catalog)}</span>
              {same && type && (issue || c.kind !== "input") && (
                <p>{issue ? reasons[issue] : display(type, active?.values[i] ?? null)}</p>
              )}
              {c.target && <p>Destination {catalog.get(c.target.fieldId)?.label ?? "Unavailable"}</p>}
            </li>
          );
        })}
      </ol>
      {active?.receipt && same && (
        <>
          <strong>{active.receipt.source}</strong>
          <p>
            {usd(active.receipt.costMicros)} paid · {time(active.receipt.observedAt)}
          </p>
          <p>Receipt {active.receipt.receiptId}</p>
        </>
      )}
      {proof && (
        <>
          <h3>Treg evidence</h3>
          <p>Choose an existing operation. Scalar verifies the current record when you calculate.</p>
          {choices.length > 0 && (
            <Choice
              label="Recent operations"
              value={entry.operationId ?? ""}
              placeholder="Select a receipt"
              options={[
                { value: "", label: "No receipt" },
                ...choices.map((x) => ({
                  value: x.id,
                  label: time(x.createdAt) + " / " + x.operation.slice(5) + " / " + x.id.slice(0, 8),
                })),
              ]}
              onChange={(id) => edit({ ...entry, operationId: id || undefined })}
            />
          )}
          {pages.pager(recent.value?.next, recent.busy)}
          <Problem text={recent.error} />
          <label className={ui.field}>
            Operation ID
            <Input
              value={entry.operationId ?? ""}
              onChange={(e) => edit({ ...entry, operationId: e.target.value.trim() || undefined })}
            />
          </label>
          {entry.operationId && (
            <Link
              className={ui.link}
              target="_blank"
              href={"/sales?view=research&request=" + encodeURIComponent(entry.operationId)}
            >
              Inspect operation in Research
            </Link>
          )}
        </>
      )}
      <Problem text={error} />
      {remove ? (
        <div role="alert" className={ui.nest}>
          <p>Remove this row and its inputs from the calculation? The CRM record stays in place.</p>
          <div className={ui.line}>
            <Button variant="destructive" onClick={() => done(null)}>
              Remove row
            </Button>
            <Button variant="ghost" onClick={() => ask(false)}>
              Keep row
            </Button>
          </div>
        </div>
      ) : (
        <div className={ui.line}>
          {!same && <Button onClick={save}>Use inputs</Button>}
          <Button variant="outline" onClick={() => ask(true)}>
            Remove from calculation
          </Button>
        </div>
      )}
    </Contents>
  );
}
