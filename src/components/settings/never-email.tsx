"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

// Settings > Never-email list: every address, domain and number Scalar will
// never contact, why each one is there, and the human-only Undo.

import { useEffect, useRef, useState } from "react";
import { Add, Download, Search, SpinnerArc, Upload } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/empty-state";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ConfirmDialog, LoadError, Loading, Note, Section, ago, api, download, useLoad } from "./kit";

type Suppression = {
  id: string;
  kind: "EMAIL" | "DOMAIN" | "PHONE";
  value: string;
  reason: string;
  rule: string | null;
  matched: string | null;
  sourceMessageId: string | null;
  undoneAt: string | null;
  createdAt: string;
};

type Why = Suppression & { source: { id: string; fromAddr: string; subject: string | null; receivedAt: string; excerpt: string } | null };

const REASON: Record<string, { label: string; variant: "secondary" | "destructive" | "warning" | "outline" }> = {
  opt_out: { label: "Opted out", variant: "secondary" },
  bounce: { label: "Bounced", variant: "warning" },
  complaint: { label: "Complaint", variant: "destructive" },
  manual: { label: "Added by you", variant: "outline" },
  import: { label: "Imported", variant: "outline" },
};

export function NeverEmailSection() {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const list = useLoad<{ suppressions: Suppression[] }>(`/api/outreach/suppressions?limit=200${query ? `&q=${encodeURIComponent(query)}` : ""}`);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [undo, setUndo] = useState<Suppression | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const rows = list.data?.suppressions ?? [];

  async function add() {
    const v = value.trim();
    if (!v || busy) return;
    setBusy(true);
    setMsg(null);
    const kind = v.includes("@") ? "EMAIL" : /^[+\d][\d\s().-]{5,}$/.test(v) ? "PHONE" : "DOMAIN";
    const r = await api("/api/outreach/suppressions", { method: "POST", json: { kind, value: v, reason: "manual" } });
    setBusy(false);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    setValue("");
    setMsg({ tone: "ok", text: `Scalar will never contact ${v}.` });
    list.reload();
  }

  async function importCsv(file: File) {
    setBusy(true);
    setMsg(null);
    try {
      const text = await file.text();
      const res = await workspaceFetch("/api/outreach/suppressions", { method: "POST", headers: { "Content-Type": "text/csv" }, body: text });
      const d = (await res.json().catch(() => ({}))) as { added?: number; errorCount?: number; errors?: { message?: string }[]; error?: string };
      if (!res.ok) setMsg({ tone: "error", text: d.error ?? "Import failed." });
      else setMsg({ tone: d.errorCount ? "error" : "ok", text: `Added ${d.added ?? 0}.${d.errorCount ? ` ${d.errorCount} rows skipped.` : ""}` });
      list.reload();
    } catch {
      setMsg({ tone: "error", text: "Couldn't read that file." });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <Section
      title="Never-email list"
      description="Opt-outs, bounces and complaints land here on their own. Scalar checks it before every send, and agents can't remove anyone."
      flush
      action={
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={busy}>
            <Upload className="size-4" />
            Import CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => download("/api/outreach/suppressions/export")}>
            <Download className="size-4" />
            Export
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv,text/plain"
            className="hidden"
            aria-label="CSV file to import"
            onChange={(e) => e.target.files?.[0] && importCsv(e.target.files[0])}
          />
        </div>
      }
    >
      <div className="flex flex-col gap-2 border-b border-border p-3 sm:flex-row">
        <div className="flex-1">
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the list" aria-label="Search the never-email list" />
        </div>
        <div className="flex flex-1 gap-2">
          <Input value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Email or domain" aria-label="Email or domain to add" />
          <Button variant="outline" onClick={add} disabled={!value.trim() || busy} aria-busy={busy}>
            {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Add className="size-4" />}
            Add
          </Button>
        </div>
      </div>
      {msg && (
        <div className="border-b border-border px-3 py-2">
          <Note tone={msg.tone}>{msg.text}</Note>
        </div>
      )}
      {list.loading && !list.data ? (
        <Loading />
      ) : list.error && !list.data ? (
        <LoadError message={list.error} onRetry={list.reload} />
      ) : rows.length === 0 ? (
        query ? (
          <p className="px-3 py-3 text-sm text-fg-tertiary">Nothing matches &quot;{query}&quot;.</p>
        ) : (
          <EmptyState
            icon={Search}
            title="Nobody on the list yet"
            description="When someone replies stop, bounces or complains, Scalar adds them here. Add an address or domain yourself any time."
          />
        )
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((s) => {
            const reason = REASON[s.reason] ?? { label: s.reason, variant: "outline" as const };
            return (
              <li key={s.id} className="flex items-center gap-2 px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
                  <span className="min-w-0 truncate font-mono text-xs text-foreground sm:flex-1">{s.value}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <Badge variant="outline">{s.kind.toLowerCase()}</Badge>
                    <Badge variant={reason.variant}>{reason.label}</Badge>
                    <span className="text-xs tabular-nums text-fg-tertiary sm:w-16 sm:text-right">{ago(s.createdAt)}</span>
                  </span>
                </div>
                <div className="flex shrink-0 items-center">
                  <WhyPopover id={s.id} />
                  <Button variant="ghost" size="sm" onClick={() => setUndo(s)}>
                    Undo
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={!!undo}
        onOpenChange={(o) => !o && setUndo(null)}
        title={`Allow ${undo?.value ?? ""} again?`}
        description={
          undo?.reason === "opt_out" || undo?.reason === "complaint"
            ? "This person asked not to be contacted. Only undo it if they asked to hear from you again. The record stays in the audit trail."
            : "Scalar may contact this address again. The record stays in the audit trail."
        }
        confirmLabel="Undo"
        destructive
        onConfirm={async () => {
          if (!undo) return;
          const r = await api(`/api/outreach/suppressions?id=${encodeURIComponent(undo.id)}`, { method: "DELETE" });
          if (!r.ok) return r.error;
          list.reload();
        }}
      />
    </Section>
  );
}

function WhyPopover({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState<Why | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function load(next: boolean) {
    setOpen(next);
    if (!next || why) return;
    const r = await api<Why>(`/api/outreach/suppressions/${id}/why`);
    if (r.ok) setWhy(r.data);
    else setErr(r.error);
  }

  return (
    <Popover open={open} onOpenChange={load}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm">
          Why?
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-2">
        {err ? (
          <Note tone="error">{err}</Note>
        ) : !why ? (
          <Loading />
        ) : (
          <>
            <p className="text-foreground">{REASON[why.reason]?.label ?? why.reason} {ago(why.createdAt)}.</p>
            {why.rule && (
              <p className="text-fg-secondary">
                <span className="text-fg-tertiary">Rule: </span>
                {why.rule}
              </p>
            )}
            {why.matched && (
              <p className="text-fg-secondary">
                <span className="text-fg-tertiary">Matched: </span>&quot;{why.matched}&quot;
              </p>
            )}
            {why.source ? (
              <div className="rounded-lg border border-border bg-surface p-2">
                <p className="truncate text-xs text-fg-tertiary">
                  {why.source.fromAddr} · {ago(why.source.receivedAt)}
                </p>
                {why.source.subject && <p className="truncate text-xs font-medium text-foreground">{why.source.subject}</p>}
                <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-xs text-fg-secondary">{why.source.excerpt}</p>
              </div>
            ) : (
              <p className="text-xs text-fg-tertiary">No source message: it was added by hand or imported.</p>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
