"use client";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  FileUpload,
  FileUploadDropzone,
  FileUploadTitle,
  FileUploadDescription,
} from "@/components/ui/file-upload";
import { display } from "@/lib/sales/records/normalize";
import { sheet, maxBytes, type Import } from "@/lib/sales/records/file";
import type { preview } from "@/lib/sales/records/import";
import { type Kind, maxRefs } from "@/lib/sales/records/contract";
import { type Session, type Catalog, api, readable, useWrite } from "./client";
import { Check, Contents, Problem } from "./panel";
import ui from "./views.module.css";

type Preview = Awaited<ReturnType<typeof preview>>;
type MapRow = { src: string; field: string; rev: string };
type Props = { session: Session; kind: Kind; catalog: Catalog; done: (msg: string) => void };
type FileState = { csv: string; name: string; headers: string[]; rows: number };
export function ImportReview({ session, kind, catalog, done }: Props) {
  const [file, open] = useState<FileState>();
  const [id, choose] = useState("");
  const [mapping, map] = useState<MapRow[]>([]);
  const [erase, allow] = useState(false);
  const [inFlight, setBusy] = useState(false);
  const [plan, show] = useState<{ input: Import; proof: Preview }>();
  const [index, page] = useState(0);
  const [onlyErrors, limit] = useState(false);
  const [ack, setAck] = useState(false);
  const write = useWrite(session);
  const { error, setError } = write;
  const busy = write.busy || inFlight;
  const fields = [...catalog.values()].filter((f) => !f.archived);
  const token = useRef(0);
  function clear() {
    open(undefined);
    show(undefined);
    setAck(false);
    setError("");
    allow(false);
    map([]);
    choose("");
  }
  async function select(file: File) {
    const now = ++token.current;
    clear();
    setBusy(true);
    try {
      if (file.size > maxBytes) throw new Error("Choose a CSV up to 512 KB.");
      const csv = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      const { headers, rows } = sheet(csv);
      if (now !== token.current) return;
      open({ name: file.name, headers, csv, rows: rows.length });
      choose(headers.find((h) => h === "id") ?? "");
      const match = fields
        .filter((f) => headers.includes(f.key))
        .slice(0, maxRefs)
        .map((f) => ({
          field: f.fieldId,
          src: f.key,
          rev: headers.includes(f.key + "__revision") ? f.key + "__revision" : "",
        }));
      map(match.length ? match : [{ field: "", src: "", rev: "" }]);
    } catch (err) {
      if (now === token.current)
        setError(err instanceof TypeError ? "Choose a UTF-8 text file." : readable(err));
    } finally {
      if (now === token.current) setBusy(false);
    }
  }
  function set(i: number, data: Partial<MapRow>) {
    map(mapping.map((m, n) => (n === i ? { ...m, ...data } : m)));
    setError("");
  }
  async function check() {
    if (!file || !id || busy || !mapping.length) return;
    setError("");
    setBusy(true);
    setAck(false);
    limit(false);
    page(0);
    try {
      const input: Import = {
        kind,
        csv: file.csv,
        mapping: {
          schemaVersion: 1,
          recordIdColumn: id,
          columns: mapping.map((m) => ({
            sourceColumn: m.src,
            fieldId: m.field,
            definitionRevision: catalog.get(m.field)!.revision,
            blank: "SKIP",
            ...(erase && { clearMarker: "REMOVE" as const }),
            ...(m.rev && { expectedRevisionColumn: m.rev }),
          })),
        },
      };
      const proof = await api<Preview>(session, "import/preview", "POST", input);
      show({ input, proof });
    } catch (err) {
      setError(readable(err));
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!plan?.proof.previewDigest || !ack || busy) return;
    const result = await write.submit("import/apply", "POST", {
      ...plan.input,
      previewDigest: plan.proof.previewDigest,
    });
    if (result) done(result.updated === 1 ? "One value imported." : result.updated + " values imported.");
  }
  const options = file?.headers.map((h) => (
    <option key={h} value={h}>
      {h}
    </option>
  ));
  const counts = plan?.proof.counts;
  const details = plan?.proof.details.filter((d) => !onlyErrors || !!d.error) ?? [];
  const ready = !!id && mapping.length > 0 && mapping.every((m) => m.src && m.field);
  return (
    <Contents
      title="Import custom values"
      subtitle={kind === "company" ? "Existing companies only" : "Existing contacts only"}
    >
      <fieldset className={ui.stack} disabled={busy} aria-busy={busy}>
        {!file ? (
          <>
            <p>
              Use a UTF-8 CSV with a header and the Scalar record ID for every row. Export this page for a
              template. No records are created.
            </p>
            <FileUpload
              maxFiles={1}
              maxFileSize={maxBytes}
              accept=".csv"
              disabled={busy}
              onFileChange={(e) => {
                if (e.acceptedFiles[0]) void select(e.acceptedFiles[0]);
              }}
              onFileReject={() => setError("Choose one CSV file up to 512 KB.")}
            >
              <FileUploadDropzone>
                <FileUploadTitle>Choose a CSV or drop it here</FileUploadTitle>
                <FileUploadDescription>512 KB · 200 rows · 500 mapped cells</FileUploadDescription>
              </FileUploadDropzone>
            </FileUpload>
          </>
        ) : (
          <>
            <div className={ui.apart}>
              <div className={ui.summary}>
                <strong>{file.name}</strong>
                <small>
                  {file.rows} {file.rows === 1 ? "row" : "rows"} · {file.headers.length}{" "}
                  {file.headers.length === 1 ? "column" : "columns"}
                </small>
              </div>
              <Button size="sm" variant="outline" onClick={clear}>
                Change file
              </Button>
            </div>
            {!plan && (
              <>
                <label>
                  Record ID column
                  <select value={id} onChange={(e) => choose(e.target.value)}>
                    <option value="">Choose column</option>
                    {options}
                  </select>
                </label>
                <p>
                  Blanks are skipped. Exact option labels or IDs, true or false and ISO dates are supported.
                  Check the apostrophe added to spreadsheet-sensitive text on export.
                </p>
                {mapping.map((m, i) => (
                  <div className={ui.section} key={i}>
                    <div className={ui.apart}>
                      <h3>Mapping {i + 1}</h3>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => map(mapping.filter((_, n) => n !== i))}
                      >
                        Remove
                      </Button>
                    </div>
                    <div className={ui.pair}>
                      <label>
                        CSV column
                        <select value={m.src} onChange={(e) => set(i, { src: e.target.value })}>
                          <option value="">Choose column</option>
                          {options}
                        </select>
                      </label>
                      <label>
                        Scalar field
                        <select
                          value={m.field}
                          onChange={(e) => {
                            const f = catalog.get(e.target.value);
                            set(i, {
                              field: e.target.value,
                              rev:
                                f && file.headers.includes(f.key + "__revision") ? f.key + "__revision" : "",
                            });
                          }}
                        >
                          <option value="">Choose field</option>
                          {fields.map((f) => (
                            <option key={f.fieldId} value={f.fieldId}>
                              {f.label} · {f.key}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <label>
                      Exported revision (optional)
                      <select value={m.rev} onChange={(e) => set(i, { rev: e.target.value })}>
                        <option value="">Use current revision</option>
                        {options}
                      </select>
                    </label>
                  </div>
                ))}
                <div className={ui.inline}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={mapping.length >= Math.min(maxRefs, fields.length)}
                    onClick={() => map([...mapping, { src: "", field: "", rev: "" }])}
                  >
                    Add mapping
                  </Button>
                </div>
                <Check id="allow-clearing" checked={erase} onChange={allow}>
                  Clear a value when the cell reads REMOVE
                </Check>
                <Problem text={error} />
                <div className={ui.inline}>
                  <Button size="sm" disabled={!ready} onClick={check}>
                    {inFlight ? "Checking" : "Preview import"}
                  </Button>
                </div>
              </>
            )}
            {plan && counts && (
              <>
                <section className={ui.section}>
                  <h3>Review changes</h3>
                  <p>
                    {counts.set} to set · {counts.clear} to clear · {counts.skipped} skipped ·{" "}
                    {counts.unchanged} unchanged
                  </p>
                  {counts.invalid + counts.stale > 0 ? (
                    <>
                      <Problem
                        text={
                          counts.invalid +
                          " invalid · " +
                          counts.stale +
                          " stale. Fix these rows before importing."
                        }
                      />
                      <Check
                        id="only-problems"
                        checked={onlyErrors}
                        onChange={(v) => {
                          limit(v);
                          page(0);
                        }}
                      >
                        Only rows with problems
                      </Check>
                    </>
                  ) : (
                    !plan.proof.previewDigest && <p>No values would change.</p>
                  )}
                  <div className={ui.inline}>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        show(undefined);
                        setError("");
                      }}
                    >
                      Edit mapping
                    </Button>
                    <Button size="sm" variant="outline" onClick={check}>
                      Refresh preview
                    </Button>
                  </div>
                </section>
                <ol className={ui.list}>
                  {details.slice(index, index + 10).map((d) => {
                    const field = catalog.get(d.fieldId);
                    const describe = (v: string | null) =>
                      field ? display(field.valueType, v, field.options) : (v ?? "Blank");
                    return (
                      <li key={d.row + ":" + d.fieldId}>
                        <small>
                          Row {d.row} · {field?.label} · {d.status}
                        </small>
                        <strong>{d.name || d.recordId}</strong>
                        {d.identity && <div>{d.identity}</div>}
                        <small>
                          {d.recordId} · Revision {d.revision}
                        </small>
                        {d.error ? (
                          <p className={ui.problem}>{d.error}</p>
                        ) : (
                          d.status !== "skip" && (
                            <>
                              <div className={ui.wrapped}>Current · {describe(d.old)}</div>
                              <div className={ui.wrapped}>Proposed · {describe(d.next)}</div>
                            </>
                          )
                        )}
                      </li>
                    );
                  })}
                </ol>
                {details.length > 10 && (
                  <div className={ui.inline}>
                    <Button variant="outline" size="sm" disabled={!index} onClick={() => page(index - 10)}>
                      Previous
                    </Button>
                    <span>
                      {index + 1} to {Math.min(index + 10, details.length)} of {details.length}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={index + 10 >= details.length}
                      onClick={() => page(index + 10)}
                    >
                      Next
                    </Button>
                  </div>
                )}
                <Problem text={error} />
                {plan.proof.previewDigest && (
                  <>
                    <Check id="import-ack" checked={ack} onChange={setAck}>
                      {counts.set + counts.clear === 1
                        ? "Apply this change"
                        : "Apply these " + (counts.set + counts.clear) + " changes"}
                      {counts.clear
                        ? ", clearing " + counts.clear + (counts.clear === 1 ? " value" : " values")
                        : ""}
                      .
                    </Check>
                    <div className={ui.inline}>
                      <Button size="sm" disabled={!ack} onClick={apply}>
                        {write.busy ? "Importing" : "Apply import"}
                      </Button>
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}
        {!file && <Problem text={error} />}
      </fieldset>
    </Contents>
  );
}
