"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Choice } from "@/components/ui/choice";
import { Input } from "@/components/ui/input";
import { titles, type Kind } from "@/lib/sales/records/contract";
import type { listBooks, runHistory, bookHistory } from "@/lib/sales/workbook/books";
import type { preview } from "@/lib/sales/workbook/evaluate";
import type { planLookups } from "@/lib/sales/workbook/planning";
import type { Scalar, Definition } from "@/lib/sales/workbook/contract";
import type { Session, Catalog } from "../views/client";
import ui from "./workbook.module.css";

export type Books = Awaited<ReturnType<typeof listBooks>>;
export type Versions = Awaited<ReturnType<typeof bookHistory>>;
export type Runs = Awaited<ReturnType<typeof runHistory>>;
export type Book = Books["items"][number];
export type Saved = Book & { version: NonNullable<Book["version"]> };
export type Calculation = Awaited<ReturnType<typeof preview>>;
export type Plan = Awaited<ReturnType<typeof planLookups>>;
export type Data = { session: Session; kind: Kind; catalog: Catalog; version: string };
export type EditorData = Data & { book: Saved };
export type Content = { name: string; definition: Definition; visibility: "WORKSPACE" | "PRIVATE" };
export const pin = (b: { id: string; revision: number }) => ({ id: b.id, revision: b.revision });
export const bookUrl = (kind: Kind, id?: string, ids: string[] = []) =>
  "/crm/research?" +
  new URLSearchParams({ kind, ...(id && { book: id }), ...(ids.length && { records: ids.join(",") }) });
export const workspaceLink = (projectId: string, task?: string) =>
  "/sales?" + new URLSearchParams({ projectId, ...(task && { task }) });
export const audience = (b: Book) => (b.visibility === "PRIVATE" ? "Only you" : "Workspace");
export const mayEdit = (s: Session, b: Book) => s.admin || b.visibility === "PRIVATE";
export const time = (v: string | Date) =>
  new Date(v).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
export const plural = (n: number, s: string) => n + " " + s + (n === 1 ? "" : "s");
export const pick = <T extends string>(keys: readonly T[], label: (key: T) => string) =>
  keys.map((value) => ({ value, label: label(value) }));
const tf = [
  { label: "Blank", value: "" },
  { label: "Yes", value: "true" },
  { label: "No", value: "false" },
];

export function Typed({
  label,
  type,
  raw,
  change,
  compact,
  required,
}: {
  label: string;
  type: Scalar;
  raw: string;
  change: (value: string) => void;
  compact?: boolean;
  required?: boolean;
}) {
  if (type === "BOOLEAN")
    return (
      <Choice
        label={label}
        hideLabel={compact}
        value={raw}
        onChange={change}
        options={required ? tf.slice(1) : tf}
      />
    );
  return (
    <label className={ui.field}>
      <span className={compact ? "sr-only" : undefined}>{label}</span>
      <Input
        type={type === "DATE" ? "date" : "text"}
        size={compact ? "sm" : "default"}
        inputMode={type === "NUMBER" ? "decimal" : type === "URL" ? "url" : "text"}
        required={required}
        autoComplete="off"
        maxLength={2000}
        value={raw}
        onChange={(e) => change(e.target.value)}
        placeholder={
          type === "DATETIME"
            ? "2026-12-01T14:00Z"
            : type === "URL"
              ? "https://"
              : compact
                ? titles[type]
                : undefined
        }
      />
    </label>
  );
}
export function Pager({
  next,
  back,
  step,
  busy,
  children,
}: {
  next?: string | number | null;
  back: () => void;
  step: () => void;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={ui.apart}>
      <div className={ui.line}>{children}</div>
      <div className={ui.line}>
        <Button type="button" size="sm" variant="ghost" onClick={back} disabled={busy || !children}>
          Previous
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy || !next} onClick={step}>
          Next
        </Button>
      </div>
    </div>
  );
}
export function usePages<T extends number | string>() {
  const [chain, set] = useState<T[]>([]);
  return {
    value: chain.at(-1),
    reset: () => set([]),
    pager: (next: T | null | undefined, busy = false) =>
      chain.length || next ? (
        <Pager
          back={() => set(chain.slice(0, -1))}
          step={() => {
            if (next) set([...chain, next]);
          }}
          busy={busy}
          next={next}
        >
          {chain.length > 0 ? "Page " + (chain.length + 1) : undefined}
        </Pager>
      ) : null,
  };
}
export function downloadCSV(name: string, csv: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.href = url;
  link.download = name + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
