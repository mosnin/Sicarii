"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

import { useState } from "react";
import type { PipelinePlan } from "@/lib/pipeline-forecast";
import { Button } from "@/components/ui/button";

function money(value: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value / 100);
}

type Props = { id: string; entries: { id: string; contact: { name: string | null; company: string | null } }[] };
export function PipelineOutlook({ id, entries }: Props) {
  const [plan, setPlan] = useState<PipelinePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    setBusy(true);
    setPlan(null);
    setError("");
    try {
      const res = await workspaceFetch("/api/pipelines/" + encodeURIComponent(id) + "/forecast", { cache: "no-store" });
      const body = await res.json();
      if (res.ok) setPlan(body);
      else setError(body.error ?? "Could not load the pipeline.");
    } catch { setError("Forecast unavailable. Retry when connected."); }
    finally { setBusy(false); }
  }
  const index = new Map(entries.map(e => [e.id, e.contact]));
  return <section className="rounded-2xl border border-border bg-background">
    <header className="flex flex-wrap items-center justify-between gap-2 p-3">
      <h3 className="text-sm font-medium">Priorities and forecast</h3>
      <Button type="button" size="sm" disabled={busy} variant="outline" onClick={load}>
        {busy ? "Checking…" : plan ? "Refresh forecast" : "Review pipeline"}
      </Button>
    </header>
    {error && <p role="status" className="px-3 pb-3 text-sm">{error}</p>}
    {plan && <div className="space-y-2 border-t border-border p-3 text-sm">
      <p className="text-xs text-fg-secondary">As of {new Date(plan.asOf).toLocaleString()}. Estimated bookings within 30 days of first qualification, based on the last 180 days of mature deals still open at the same age.</p>
      {plan.currencies.map(c => <div className="flex flex-wrap gap-3 tabular-nums" key={c.currency}>
        <span>{money(c.value, c.currency)} eligible</span>
        <span>{c.expected == null ? "Estimate withheld" : money(c.expected, c.currency) + " estimated"}</span>
        <span>{c.covered} of {c.deals} modeled</span>
      </div>)}
      {!plan.currencies.length && <p>No eligible open value.</p>}
      <p className="text-xs text-fg-tertiary">At least {plan.minimum} comparable deals are needed per estimate. Review priorities do not authorize contact.</p>
      <ol className="max-h-72 divide-y divide-border overflow-auto">
        {plan.queue.map(item => {
          const contact = index.get(item.id);
          return <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0 flex-1 break-words">
              <p className="font-medium">{contact?.name || contact?.company || "Opportunity"}</p>
              <p className="text-xs text-fg-secondary">{item.reason}
                {item.model && " · " + item.model.won + " wins from " + item.model.sample + " comparable deals"}
                {item.projection != null && item.currency && " · " + money(item.projection, item.currency) + " estimated"}
              </p>
            </div>
            <Button size="sm" type="button" variant="ghost" onClick={() => {
              const card = document.getElementById("deal-" + item.id);
              card?.scrollIntoView({ block: "center", inline: "center" });
              card?.focus({ preventScroll: true });
            }}>Locate deal</Button>
          </li>;
        })}
      </ol>
    </div>}
  </section>;
}
