"use client";

// Settings > Signals: the website signal catalog and which ones Scalar may
// collect for this workspace. Confirming is human only (no agent tool).

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog, LoadError, Loading, Note, Section, api, useLoad } from "./kit";

export type SignalEntry = {
  code: string;
  label: string;
  description: string;
  cost: "free" | "paid";
  stage: string;
  numeric?: boolean;
  confirmed: boolean;
  companies: number;
};

export function SignalsSection() {
  const data = useLoad<{ catalog: SignalEntry[]; confirmed: string[] }>("/api/prospecting/signals");
  const [picked, setPicked] = useState<string[] | null>(null);
  const [confirm, setConfirm] = useState<"selected" | "free" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const catalog = data.data?.catalog ?? [];
  const confirmed = data.data?.confirmed ?? [];
  const sel = picked ?? confirmed;
  const dirty = JSON.stringify([...sel].sort()) !== JSON.stringify([...confirmed].sort());

  async function save(codes: string[] | "free") {
    const r = await api<{ confirmed: string[] }>("/api/prospecting/signals/confirm", { method: "POST", json: { codes } });
    if (!r.ok) return r.error;
    setPicked(null);
    setMsg(`Scalar now collects ${r.data.confirmed.length} signals when it profiles a company.`);
    data.reload();
  }

  return (
    <Section
      title="Signals"
      description="What Scalar may look for on a company's own website when it profiles it. Free signals cost nothing; paid ones spend credits."
      flush
      action={
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setConfirm("free")} disabled={!data.data}>
            Confirm all free
          </Button>
          <Button size="sm" onClick={() => setConfirm("selected")} disabled={!dirty}>
            Confirm selected
          </Button>
        </div>
      }
    >
      {data.loading && !data.data ? (
        <Loading label="Loading signals" />
      ) : data.error && !data.data ? (
        <LoadError message={data.error} onRetry={data.reload} />
      ) : (
        <>
          {(msg || confirmed.length === 0) && (
            <div className="border-b border-border px-3 py-2">
              {msg ? <Note tone="ok">{msg}</Note> : <Note tone="muted">No signals confirmed yet. Profiles record nothing until you pick some.</Note>}
            </div>
          )}
          <ul className="divide-y divide-border">
            {catalog.map((s) => {
              const on = sel.includes(s.code);
              return (
                <li key={s.code}>
                  <div className="flex items-start gap-3 px-3 py-2.5">
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium text-foreground">{s.label}</span>
                        <Badge variant={s.cost === "free" ? "secondary" : "warning"}>{s.cost === "free" ? "Free" : "Paid"}</Badge>
                        {s.confirmed && <Badge variant="success">Collecting</Badge>}
                      </span>
                      <span className="mt-0.5 block text-xs text-fg-tertiary">{s.description}</span>
                    </span>
                    <span className="shrink-0 text-right text-xs tabular-nums text-fg-tertiary">
                      {s.companies.toLocaleString()} {s.companies === 1 ? "company" : "companies"}
                    </span>
                    <Switch
                      checked={on}
                      aria-label={`Collect ${s.label}`}
                      className="mt-0.5"
                      onCheckedChange={(next) => setPicked(next ? [...sel, s.code] : sel.filter((x) => x !== s.code))}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm === "free" ? "Collect every free signal?" : `Collect ${sel.length} signals?`}
        description="From the next profile on, Scalar records only these signals, read from each company's own homepage, robots.txt, sitemap and job board."
        confirmLabel="Confirm"
        onConfirm={() => save(confirm === "free" ? "free" : sel)}
      />
    </Section>
  );
}
