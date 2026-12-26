"use client";

// The cohort builder: companies by the website signals they carry now. Pick
// must-have and excluded signals, numeric ranges and a minimum fit; page the
// results, export them, or save their contacts as a segment.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Building, Download, SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LoadError, Loading, Note, api, download, useLoad } from "@/components/settings/kit";
import type { SignalEntry } from "@/components/settings/signals";

type Mode = "any" | "must" | "exclude";
type Row = {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  industry: string | null;
  location: string | null;
  fitScore: number | null;
  contacts: number;
  signals: string[];
};
type Result = { total: number; page: number; pageSize: number; pages: number; rows: Row[] };

const PAGE_SIZE = 50;

export function CohortBuilder() {
  const catalog = useLoad<{ catalog: SignalEntry[] }>("/api/prospecting/signals");
  const [modes, setModes] = useState<Record<string, Mode>>({});
  const [ranges, setRanges] = useState<Record<string, { min: string; max: string }>>({});
  const [minFit, setMinFit] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const signals = catalog.data?.catalog ?? [];
  const label = (code: string) => signals.find((s) => s.code === code)?.label ?? code;

  const filters = useMemo(() => {
    const must = Object.entries(modes).filter(([, m]) => m === "must").map(([c]) => c);
    const exclude = Object.entries(modes).filter(([, m]) => m === "exclude").map(([c]) => c);
    const range = Object.entries(ranges)
      .filter(([, r]) => r.min.trim() !== "" || r.max.trim() !== "")
      .map(([c, r]) => `${c}:${r.min.trim()}:${r.max.trim()}`);
    const fit = minFit.trim() === "" ? null : Number(minFit);
    return { must, exclude, range, minFit: fit != null && Number.isFinite(fit) ? fit : null };
  }, [modes, ranges, minFit]);

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    filters.must.forEach((c) => p.append("must", c));
    filters.exclude.forEach((c) => p.append("exclude", c));
    filters.range.forEach((r) => p.append("range", r));
    if (filters.minFit != null) p.set("minFit", String(filters.minFit));
    return p.toString();
  }, [filters]);

  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      setLoading(true);
      const r = await api<Result>(`/api/prospecting/cohort?${qs}${qs ? "&" : ""}page=${page}&pageSize=${PAGE_SIZE}`);
      if (!live) return;
      setLoading(false);
      if (r.ok) {
        setResult(r.data);
        setErr(null);
      } else setErr(r.error);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [qs, page]);

  const setMode = (code: string, m: Mode) => {
    setPage(1);
    setModes((p) => ({ ...p, [code]: m }));
  };
  const setRange = (code: string, k: "min" | "max", v: string) => {
    setPage(1);
    setRanges((p) => ({ ...p, [code]: { min: p[code]?.min ?? "", max: p[code]?.max ?? "", [k]: v } }));
  };
  const active = filters.must.length + filters.exclude.length + filters.range.length + (filters.minFit != null ? 1 : 0);

  return (
    <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
      <aside className="min-w-0 rounded-2xl border border-border bg-card lg:self-start">
        <header className="flex h-10 items-center justify-between border-b border-border px-3">
          <h2 className="text-sm font-medium text-foreground">Filters {active > 0 && <span className="text-fg-light">{active}</span>}</h2>
          {active > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setModes({});
                setRanges({});
                setMinFit("");
                setPage(1);
              }}
            >
              Clear
            </Button>
          )}
        </header>
        <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-2.5">
          <label htmlFor="cohort-min-fit" className="text-sm text-fg-secondary">
            Min fit score
          </label>
          <Input
            id="cohort-min-fit"
            type="number"
            min={0}
            max={100}
            value={minFit}
            onChange={(e) => {
              setPage(1);
              setMinFit(e.target.value);
            }}
            placeholder="0"
            className="w-20"
          />
        </div>
        {catalog.loading && !catalog.data ? (
          <Loading label="Loading signals" />
        ) : catalog.error && !catalog.data ? (
          <LoadError message={catalog.error} onRetry={catalog.reload} />
        ) : (
          <ul className="divide-y divide-border">
            {signals.map((s) => {
              const m = modes[s.code] ?? "any";
              return (
                <li key={s.code} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-sm text-foreground" title={s.description}>
                      {s.label}
                    </span>
                    <div role="radiogroup" aria-label={s.label} className="flex shrink-0 gap-0.5">
                      {(
                        [
                          ["any", "Any"],
                          ["must", "Has"],
                          ["exclude", "Not"],
                        ] as const
                      ).map(([v, l]) => (
                        <Button
                          key={v}
                          size="sm"
                          variant={m === v ? (v === "exclude" ? "destructive" : "secondary") : "ghost"}
                          role="radio"
                          aria-checked={m === v}
                          onClick={() => setMode(s.code, v)}
                        >
                          {l}
                        </Button>
                      ))}
                    </div>
                  </div>
                  {s.numeric && (
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <Input size="sm" type="number" value={ranges[s.code]?.min ?? ""} onChange={(e) => setRange(s.code, "min", e.target.value)} placeholder="min" aria-label={`${s.label} minimum`} />
                      <span className="text-xs text-fg-tertiary">to</span>
                      <Input size="sm" type="number" value={ranges[s.code]?.max ?? ""} onChange={(e) => setRange(s.code, "max", e.target.value)} placeholder="max" aria-label={`${s.label} maximum`} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </aside>

      <section className="min-w-0 rounded-2xl border border-border bg-card">
        <header className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5">
          <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
            {result ? `${result.total.toLocaleString()} ${result.total === 1 ? "company" : "companies"}` : "Companies"}
            {loading && <SpinnerArc animate="none" className="size-4 animate-spin text-fg-tertiary" />}
          </h2>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={!result?.total} onClick={() => download(`/api/prospecting/cohort.csv${qs ? `?${qs}` : ""}`)}>
              <Download className="size-4" />
              Export CSV
            </Button>
            <Button size="sm" disabled={!result?.total} onClick={() => setSaveOpen(true)}>
              Save as segment
            </Button>
          </div>
        </header>
        {err && !result ? (
          <LoadError message={err} />
        ) : !result ? (
          <Loading label="Finding companies" />
        ) : result.rows.length === 0 ? (
          <EmptyState
            icon={Building}
            title={active ? "No company matches" : "No profiled companies yet"}
            description={
              active
                ? "Loosen a filter. Signals come from each company's own site when Scalar profiles it."
                : "Profile companies from their record page, or confirm signals in Settings so new profiles collect them."
            }
            action={
              !active ? (
                <Button variant="outline" asChild>
                  <Link href="/settings?tab=signals">Choose signals</Link>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            {err && (
              <div className="border-b border-border px-3 py-2">
                <Note tone="error">{err}</Note>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="twenty-table">
                <thead>
                  <tr>
                    <th>Company</th>
                    <th>Fit</th>
                    <th>People</th>
                    <th>Signals</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((r) => (
                    <tr key={r.id}>
                      <td className="max-w-64">
                        <Link href={`/crm/entity/${r.id}`} className="block truncate font-medium text-foreground hover:underline">
                          {r.name}
                        </Link>
                        {(r.domain || r.industry) && <span className="block truncate text-xs text-fg-tertiary">{[r.domain, r.industry].filter(Boolean).join(" · ")}</span>}
                      </td>
                      <td className="text-right tabular-nums">{r.fitScore ?? <span className="text-fg-light">none</span>}</td>
                      <td className="text-right tabular-nums text-fg-secondary">{r.contacts}</td>
                      <td>
                        <div className="flex max-w-md flex-wrap gap-1 py-1">
                          {r.signals.slice(0, 4).map((c) => (
                            <Badge key={c} variant="outline">
                              {label(c)}
                            </Badge>
                          ))}
                          {r.signals.length > 4 && <span className="text-xs text-fg-tertiary">+{r.signals.length - 4}</span>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-border px-3 py-2">
              <span className="mr-auto text-xs tabular-nums text-fg-tertiary">
                Page {result.page} of {Math.max(1, result.pages)}
              </span>
              <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= result.pages || loading} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </>
        )}
      </section>

      <SaveSegmentDialog open={saveOpen} onOpenChange={setSaveOpen} filters={filters} total={result?.total ?? 0} />
    </div>
  );
}

function SaveSegmentDialog({
  open,
  onOpenChange,
  filters,
  total,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  filters: { must: string[]; exclude: string[]; range: string[]; minFit: number | null };
  total: number;
}) {
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ companies: number; contacts: number } | null>(null);

  function change(o: boolean) {
    if (!o) {
      setErr(null);
      setDone(null);
    }
    onOpenChange(o);
  }

  async function save() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setErr(null);
    const r = await api<{ companies: number; contacts: number }>("/api/prospecting/cohort/segment", {
      method: "POST",
      json: {
        name: name.trim(),
        goal: goal.trim() || undefined,
        must: filters.must,
        exclude: filters.exclude,
        range: filters.range,
        minFit: filters.minFit ?? undefined,
      },
    });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setDone(r.data);
    setName("");
    setGoal("");
  }

  return (
    <Dialog open={open} onOpenChange={(d) => change(d.open)}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Save as segment</DialogTitle>
          <DialogDescription>The people at these {total.toLocaleString()} companies become a segment you can work as a pipeline.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {done ? (
            <Note tone="ok">
              Saved {done.contacts.toLocaleString()} people from {done.companies.toLocaleString()} companies.
            </Note>
          ) : (
            <>
              <label className="block space-y-1.5 text-sm">
                <span className="text-fg-secondary">Name</span>
                <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="Agencies running Google Ads" />
              </label>
              <label className="block space-y-1.5 text-sm">
                <span className="text-fg-secondary">Goal (optional)</span>
                <Textarea value={goal} onChange={(e) => setGoal(e.target.value)} rows={2} maxLength={2000} placeholder="Book audits with owners" />
              </label>
              <Note tone="error">{err}</Note>
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {done ? (
            <>
              <Button variant="outline" onClick={() => change(false)}>
                Close
              </Button>
              <Button asChild>
                <Link href="/field">Open segments</Link>
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => change(false)}>
                Cancel
              </Button>
              <Button onClick={save} disabled={!name.trim() || busy} aria-busy={busy}>
                {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
                Save segment
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
