"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

// Import contacts from a CSV (pasted or uploaded). Dedupes by email, links
// companies by domain, skips the never-email list, never sends anything.

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SpinnerArc, Upload } from "@/components/jiggicons";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Note } from "@/components/settings/kit";

type Result = {
  created: number;
  updated: number;
  skipped: number;
  suppressed: number;
  errors: { row: number; message: string }[];
  verified?: number;
  verifyNote?: string;
  unknownHeaders?: string[];
  truncated?: boolean;
};

const MAX_BYTES = 5 * 1024 * 1024;

export function ImportContactsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [verify, setVerify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  function change(o: boolean) {
    if (!o) {
      setCsv("");
      setFileName(null);
      setErr(null);
      setRes(null);
    }
    onOpenChange(o);
  }

  async function pick(file: File) {
    if (file.size > MAX_BYTES) return setErr("That file is over 5 MB. Split it and import in parts.");
    setErr(null);
    setFileName(file.name);
    setCsv(await file.text());
  }

  async function run() {
    if (!csv.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await workspaceFetch(`/api/contacts/import${verify ? "?verify=1" : ""}`, { method: "POST", headers: { "Content-Type": "text/csv" }, body: csv });
      const d = (await r.json().catch(() => ({}))) as Result & { error?: string };
      if (!r.ok) setErr(r.status === 429 ? "Too many imports. Wait a minute and try again." : d.error ?? "Import failed.");
      else {
        setRes(d);
        router.refresh();
      }
    } catch {
      setErr("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(d) => change(d.open)}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Import contacts</DialogTitle>
          <DialogDescription>
            Columns: name, email, company, title, website, linkedin, phone. Existing emails are updated, companies are linked by domain, and nobody on your never-email list is added. Nothing is sent.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {res ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {(
                  [
                    ["Created", res.created],
                    ["Updated", res.updated],
                    ["Skipped", res.skipped],
                    ["Never-email", res.suppressed],
                    ["Errors", res.errors.length],
                  ] as const
                ).map(([label, n]) => (
                  <div key={label} className="rounded-2xl border border-border p-2.5">
                    <p className="twenty-label">{label}</p>
                    <p className="text-xl font-semibold tabular-nums text-foreground">{n.toLocaleString()}</p>
                  </div>
                ))}
              </div>
              {res.verified != null && <Note tone="muted">Verified {res.verified} addresses.</Note>}
              {res.verifyNote && <Note tone="muted">{res.verifyNote}</Note>}
              {res.unknownHeaders?.length ? <Note tone="muted">Ignored columns: {res.unknownHeaders.join(", ")}</Note> : null}
              {res.truncated && <Note tone="error">The file had more rows than one import takes; the rest were not read.</Note>}
              {res.errors.length > 0 && (
                <ul className="max-h-40 divide-y divide-border overflow-auto rounded-2xl border border-border text-xs">
                  {res.errors.map((e) => (
                    <li key={`${e.row}-${e.message}`} className="flex gap-2 px-2.5 py-1.5">
                      <span className="shrink-0 tabular-nums text-fg-tertiary">Row {e.row}</span>
                      <span className="text-fg-secondary">{e.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                  <Upload className="size-4" />
                  Upload CSV
                </Button>
                <span className="min-w-0 truncate text-xs text-fg-tertiary">{fileName ?? "or paste it below"}</span>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,text/csv,text/plain"
                  className="hidden"
                  aria-label="CSV file"
                  onChange={(e) => e.target.files?.[0] && pick(e.target.files[0])}
                />
              </div>
              <Textarea
                value={csv}
                onChange={(e) => {
                  setCsv(e.target.value);
                  setFileName(null);
                }}
                rows={8}
                placeholder={"name,email,company,title\nAda Lovelace,ada@example.com,Example Co,CEO"}
                aria-label="CSV text"
              />
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm text-foreground">Verify emails</p>
                  <p className="text-xs text-fg-tertiary">Checks up to the first 25 addresses now. Uses credits only on a definite answer.</p>
                </div>
                <Switch checked={verify} onCheckedChange={setVerify} aria-label="Verify emails" />
              </div>
              <Note tone="error">{err}</Note>
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {res ? (
            <Button onClick={() => change(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => change(false)}>
                Cancel
              </Button>
              <Button onClick={run} disabled={!csv.trim() || busy} aria-busy={busy}>
                {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
                {busy ? "Importing" : "Import"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
