"use client";

// Prospecting on the company page: the website signals it carries now (with
// evidence), Profile now, the fit score with its reasons, and Find people on
// their site.

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Globe, PersonSearch, SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadError, Loading, Note, ago, api, useLoad } from "@/components/settings/kit";
import { EmailStatusBadge } from "./contact-prospecting";

function Panel({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-2xl border border-border bg-background">
      <header className="flex h-10 items-center justify-between gap-2 border-b border-border px-3">
        <h2 className="truncate text-sm font-medium text-foreground">{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

type Signals = {
  profiledAt: string | null;
  signals: { code: string; label: string; num: number | null; text: string | null; evidence: string | null; source: string; observedAt: string }[];
  cleared: { code: string; text: string | null; observedAt: string }[];
};

const PROFILE_STATUS: Record<string, string> = {
  fresh: "Profiled recently, so nothing new was read.",
  unreachable: "The site didn't answer. Scalar will try again in a week.",
  challenged: "The site blocks automated visits. Scalar will try again later.",
  off_domain: "The site redirects to another domain, so nothing was recorded.",
};

export function EntitySignals({ entityId, hasDomain }: { entityId: string; hasDomain: boolean }) {
  const router = useRouter();
  const data = useLoad<Signals>(`/api/prospecting/entities/${entityId}/signals`);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error" | "muted"; text: string } | null>(null);

  async function profile() {
    setBusy(true);
    setMsg(null);
    const r = await api<{ status: string; recorded: number; message?: string }>(`/api/prospecting/entities/${entityId}/profile`, { method: "POST", json: { force: true } });
    setBusy(false);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    setMsg(
      r.data.status === "ok"
        ? { tone: "ok", text: `Read the site and recorded ${r.data.recorded} ${r.data.recorded === 1 ? "change" : "changes"}.` }
        : { tone: "muted", text: r.data.message ?? PROFILE_STATUS[r.data.status] ?? "Nothing recorded." },
    );
    data.reload();
    router.refresh();
  }

  const d = data.data;
  return (
    <Panel
      title="Website signals"
      action={
        <Button variant="ghost" size="sm" onClick={profile} disabled={busy || !hasDomain} aria-busy={busy} title={hasDomain ? undefined : "Add a website first"}>
          {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Globe className="size-4" />}
          Profile now
        </Button>
      }
    >
      {data.loading && !d ? (
        <Loading />
      ) : data.error && !d ? (
        <LoadError message={data.error} onRetry={data.reload} />
      ) : d ? (
        <div>
          <p className="border-b border-border px-3 py-2 text-xs text-fg-tertiary">
            {d.profiledAt ? `Profiled ${ago(d.profiledAt)} from the company's own site.` : hasDomain ? "Not profiled yet. Profile now reads the homepage, robots.txt, sitemap and job board. Free." : "Add a website to profile this company."}
          </p>
          {msg && (
            <div className="border-b border-border px-3 py-2">
              <Note tone={msg.tone}>{msg.text}</Note>
            </div>
          )}
          {d.signals.length === 0 ? (
            <p className="px-3 py-3 text-sm text-fg-tertiary">
              {d.profiledAt ? "No signals found on the site." : "No signals yet."}{" "}
              <Link href="/settings?tab=signals" className="text-primary hover:underline">
                Choose which signals to collect
              </Link>
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {d.signals.map((s) => (
                <li key={`${s.code}-${s.text ?? ""}`} className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-foreground">{s.label}</span>
                    {s.num != null && s.num !== 1 && <Badge variant="outline">{s.num.toLocaleString()}</Badge>}
                    {s.text && <span className="min-w-0 truncate text-xs text-fg-secondary">{s.text}</span>}
                    <span className="ml-auto text-xs tabular-nums text-fg-tertiary">{ago(s.observedAt)}</span>
                  </div>
                  {s.evidence && <p className="mt-0.5 line-clamp-2 break-all font-mono text-xs text-fg-tertiary">{s.evidence}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </Panel>
  );
}

type Reason = { label: string; points: number };

export function FitScore({ entityId, score, reasons }: { entityId: string; score: number | null; reasons: Reason[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function recompute() {
    setBusy(true);
    setErr(null);
    const r = await api("/api/prospecting/fit/recompute", { method: "POST", json: { entityId } });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    router.refresh();
  }

  return (
    <Panel
      title="Fit score"
      action={
        <Button variant="ghost" size="sm" onClick={recompute} disabled={busy} aria-busy={busy}>
          {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          Recompute
        </Button>
      }
    >
      <div className="p-3">
        {score == null ? (
          <p className="text-sm text-fg-tertiary">Not scored yet. Recompute scores it from your product, its people and its signals.</p>
        ) : (
          <>
            <p className="text-xl font-semibold tabular-nums text-foreground">
              {score}
              <span className="text-sm font-normal text-fg-tertiary"> / 100</span>
            </p>
            {reasons.length > 0 && (
              <ul className="mt-2 space-y-1">
                {reasons.map((r) => (
                  <li key={r.label} className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="min-w-0 text-fg-secondary">{r.label}</span>
                    <span className={"shrink-0 tabular-nums " + (r.points < 0 ? "text-destructive" : r.points > 0 ? "text-foreground" : "text-fg-tertiary")}>
                      {r.points > 0 ? `+${r.points}` : r.points}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {err && (
          <div className="mt-2">
            <Note tone="error">{err}</Note>
          </div>
        )}
      </div>
    </Panel>
  );
}

type TeamResult = {
  status: string;
  message?: string;
  pagesScanned: number;
  people: { name: string; title: string | null; source: string; page: string }[];
  created: { id: string; name: string | null; title: string | null; email: string | null; emailStatus: string | null; generic?: boolean }[];
  pattern: string | null;
  emailsFound?: number;
};

export function FindPeople({ entityId, hasDomain }: { entityId: string; hasDomain: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<TeamResult | null>(null);

  async function find() {
    setBusy(true);
    setErr(null);
    const r = await api<TeamResult>(`/api/prospecting/entities/${entityId}/people`, { method: "POST", json: {} });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setRes(r.data);
    if (r.data.created.length) router.refresh();
  }

  return (
    <Panel
      title="People on their site"
      action={
        <Button variant="ghost" size="sm" onClick={find} disabled={busy || !hasDomain} aria-busy={busy} title={hasDomain ? undefined : "Add a website first"}>
          {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <PersonSearch className="size-4" />}
          {busy ? "Reading their team page" : "Find people"}
        </Button>
      }
    >
      <div className="p-3 text-sm">
        {err ? (
          <Note tone="error">{err}</Note>
        ) : !res ? (
          <p className="text-fg-tertiary">
            {hasDomain
              ? "Scalar reads the company's own team and about pages, learns its email format, and adds up to two decision makers. Free."
              : "Add a website to find people on it."}
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-fg-secondary">
              {res.message ??
                `Read ${res.pagesScanned} ${res.pagesScanned === 1 ? "page" : "pages"}, found ${res.people.length} ${res.people.length === 1 ? "person" : "people"}${res.pattern ? `, email format ${res.pattern}` : ""}.`}
            </p>
            {res.created.length > 0 ? (
              <div>
                <p className="twenty-label">Added to your CRM</p>
                <ul className="mt-1 divide-y divide-border rounded-2xl border border-border">
                  {res.created.map((c) => (
                    <li key={c.id}>
                      <Link href={`/crm/${c.id}`} className="flex min-h-9 items-center gap-2 px-2.5 py-1.5 hover:bg-hover">
                        <span className="min-w-0 truncate font-medium text-foreground">{c.name ?? "Unnamed"}</span>
                        {c.title && <span className="hidden min-w-0 truncate text-fg-tertiary sm:inline">{c.title}</span>}
                        <span className="ml-auto shrink-0">{c.email ? <EmailStatusBadge status={c.emailStatus} /> : <Badge variant="outline">No email</Badge>}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              res.status === "ok" && <p className="text-fg-tertiary">Nobody new was added: they are already in your CRM, or no decision maker was named.</p>
            )}
            {res.people.length > res.created.length && (
              <div>
                <p className="twenty-label">Found on the site</p>
                <ul className="mt-1 space-y-0.5">
                  {res.people.map((p) => (
                    <li key={`${p.name}-${p.page}`} className="flex gap-2 text-xs">
                      <span className="text-foreground">{p.name}</span>
                      {p.title && <span className="truncate text-fg-tertiary">{p.title}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}
