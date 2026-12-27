"use client";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Choice } from "@/components/ui/choice";
import { Input } from "@/components/ui/input";
import { micros, decimal } from "@/lib/sales/amount";
import { compile } from "@/lib/sales/workbook/formula";
import { definition as schema, maxColumns } from "@/lib/sales/workbook/contract";
import { usesProof } from "@/lib/sales/workbook/exchange";
import { titles } from "@/lib/sales/records/contract";
import { readable, useWrite, viewLink } from "../views/client";
import { Contents, Problem } from "../views/panel";
import { blank, ColumnForm, describe } from "./columns";
import { pin, type Content, type Data, type Saved } from "./shared";
import ui from "./workbook.module.css";

type Props = Data & {
  book?: Saved;
  initial: Content;
  copy?: boolean;
  done: (id: string, revision: number) => void;
};
export function Editor({ session, kind, book, initial, copy, catalog, done }: Props) {
  const [name, rename] = useState(initial.name);
  const [audience, share] = useState(initial.visibility);
  const [limit, changeLimit] = useState(decimal(initial.definition.maxCostMicros));
  const [columns, set] = useState(initial.definition.columns);
  const [index, edit] = useState<number>();
  const writer = useWrite(session);
  const [message, fail] = useState("");
  const value = micros(limit, 12500000);
  const d = { ...initial.definition, columns, maxCostMicros: value ?? 0 };
  const fields = usesProof(d);
  const existing = book && !copy ? pin(book) : undefined;
  let issue = "";
  let types: ReturnType<typeof compile>["types"] | undefined;
  if (!schema.safeParse(d).success) issue = "Check that this workbook has 1 to 24 valid columns.";
  else
    try {
      types = compile(d, catalog).types;
    } catch (e) {
      issue = readable(e);
    }
  if (index !== undefined)
    return (
      <ColumnForm
        start={columns[index] ?? blank(columns)}
        columns={columns}
        catalog={catalog}
        kind={kind}
        creating={index === columns.length}
        done={(v) => {
          const next = [...columns];
          next[index] = v;
          set(next);
          edit(undefined);
          fail("");
          writer.setError("");
        }}
        back={() => edit(undefined)}
      />
    );
  function move(i: number, by: number) {
    const next = [...columns];
    const item = next.splice(i, 1)[0];
    next.splice(i + by, 0, item);
    set(next);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (issue) return;
    if (!name.trim()) return fail("Name the workbook first.");
    if (fields && audience === "WORKSPACE" && value === null)
      return fail("Enter $0 to $12.50 with up to six decimal places.");
    const result = await writer.submit("workbooks/save", "POST", {
      name: name.trim(),
      visibility: audience,
      definition: { ...d, maxCostMicros: fields && audience === "WORKSPACE" ? value : 0 },
      existing,
    });
    if (result?.id && result.revision) done(result.id, result.revision);
  }
  return (
    <Contents
      title={copy ? "Copy workbook" : existing ? "Edit workbook" : "New workbook"}
      subtitle={kind === "company" ? "Use company records." : "Use contact records."}
    >
      <form onSubmit={save}>
        <fieldset disabled={writer.busy} aria-busy={writer.busy} className={ui.stack}>
          <label className={ui.field}>
            Workbook name
            <Input required maxLength={80} value={name} onChange={(e) => rename(e.target.value)} />
          </label>
          {session.admin && !existing ? (
            <Choice
              label="Who can use this"
              value={audience}
              options={[
                { label: "Only you", value: "PRIVATE" },
                { label: "Workspace", value: "WORKSPACE" },
              ]}
              onChange={share}
            />
          ) : (
            <p>
              {audience === "WORKSPACE"
                ? "Everyone in this workspace can use this workbook."
                : "This workbook is private to you."}
            </p>
          )}
          <p>Names, constants and formulas are saved with each revision. Keep personal data in row inputs.</p>
          <div className={ui.apart}>
            <h3>
              Columns ({columns.length}/{maxColumns})
            </h3>
            {columns.length < maxColumns && (
              <Button type="button" size="sm" variant="outline" onClick={() => edit(columns.length)}>
                Add column
              </Button>
            )}
          </div>
          <ol className={ui.block}>
            {columns.map((col, i) => (
              <li key={col.id} className={ui.entry}>
                <div className={ui.apart}>
                  <strong>{col.label}</strong>
                  {types?.has(col.id) && <span className={ui.meta}>{titles[types.get(col.id)!]}</span>}
                </div>
                <p>{describe(col, columns, catalog)}</p>
                <span className={ui.meta}>
                  Key {col.id}
                  {col.target
                    ? " / Proposes " + (catalog.get(col.target.fieldId)?.label ?? "unavailable field")
                    : ""}
                </span>
                <div className={ui.line}>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={"Edit " + col.label}
                    onClick={() => edit(i)}
                  >
                    Edit
                  </Button>
                  {i > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={"Move " + col.label + " up"}
                      onClick={() => move(i, -1)}
                    >
                      Up
                    </Button>
                  )}
                  {i + 1 < columns.length && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={"Move " + col.label + " down"}
                      onClick={() => move(i, 1)}
                    >
                      Down
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={"Remove " + col.label}
                    onClick={() => set(columns.filter((x) => x !== col))}
                  >
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ol>
          {fields && audience === "WORKSPACE" && (
            <>
              <label className={ui.field}>
                Lookup limit for this revision (USD)
                <Input
                  inputMode="decimal"
                  value={limit}
                  onChange={(e) => changeLimit(e.target.value)}
                  required
                />
              </label>
              <p>
                Use 0 for existing receipts only. The limit covers all projects and cannot exceed $12.50. Each
                paid task also needs the live Admetos wallet.
              </p>
            </>
          )}
          {fields && audience === "PRIVATE" && (
            <p>Private workbooks use existing receipts. Only shared workbooks can queue paid research.</p>
          )}
          {existing && book && book.queuedMicros > 0 && (
            <p role="alert">
              Saving a revision starts a new allowance. Older lookup tasks that have yet to reserve funds will
              stop.
            </p>
          )}
          {session.admin && (
            <Link className={ui.link} target="_blank" href={viewLink(kind)}>
              Manage CRM fields in a new tab
            </Link>
          )}
          <Problem text={message || issue || writer.error} />
          <div className={ui.line}>
            <Button type="submit" disabled={!!issue}>
              {writer.busy
                ? "Saving..."
                : existing
                  ? "Save revision"
                  : copy
                    ? "Save copy"
                    : "Create workbook"}
            </Button>
          </div>
        </fieldset>
      </form>
    </Contents>
  );
}
