"use client";

// Settings > Webhooks: signed endpoints Scalar POSTs events to. The signing
// secret is shown once at creation; deliveries show their state.

import { useState } from "react";
import { Add, Delete, Network, Send, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog, CopyField, LoadError, Loading, Note, Section, ago, api, useLoad } from "./kit";

type Endpoint = { id: string; url: string; events: string[]; active: boolean; createdAt: string };
type Delivery = {
  id: string;
  endpointId: string;
  event: string;
  attempts: number;
  deliveredAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  createdAt: string;
  state: "delivered" | "pending" | "failed";
};

const STATE: Record<Delivery["state"], { label: string; variant: "success" | "secondary" | "destructive" }> = {
  delivered: { label: "Delivered", variant: "success" },
  pending: { label: "Retrying", variant: "secondary" },
  failed: { label: "Failed", variant: "destructive" },
};

export function WebhooksSection() {
  const list = useLoad<{ endpoints: Endpoint[]; events: string[] }>("/api/webhook-endpoints");
  const deliveries = useLoad<{ deliveries: Delivery[] }>("/api/webhook-endpoints/deliveries?limit=25");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ url: string; secret: string } | null>(null);
  const all = list.data?.events ?? [];
  const endpoints = list.data?.endpoints ?? [];

  async function create() {
    if (!url.trim() || busy) return;
    setBusy(true);
    setErr(null);
    const r = await api<{ endpoint: Endpoint & { secret: string } }>("/api/webhook-endpoints", { method: "POST", json: { url: url.trim(), events } });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setSecret({ url: r.data.endpoint.url, secret: r.data.endpoint.secret });
    setUrl("");
    setEvents([]);
    list.reload();
  }

  const refresh = () => {
    list.reload();
    deliveries.reload();
  };

  return (
    <div className="space-y-8">
      <Section title="Webhooks" description="Scalar POSTs a signed JSON event to your URL when something happens. No events picked means all of them." flush>
        <div className="space-y-2 border-b border-border p-3">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} placeholder="https://your-app.example.com/scalar" aria-label="Endpoint URL" />
            <Button onClick={create} disabled={!url.trim() || busy} aria-busy={busy}>
              {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Add className="size-4" />}
              Add endpoint
            </Button>
          </div>
          {all.length > 0 && <EventPicker all={all} value={events} onChange={setEvents} />}
          <Note tone="error">{err}</Note>
        </div>

        {secret && (
          <div className="space-y-2 border-b border-border bg-tag-orange-bg/40 p-3">
            <p className="text-sm font-medium text-foreground">Copy the signing secret now. It won&apos;t be shown again.</p>
            <p className="text-xs text-fg-tertiary">For {secret.url}. Check each request&apos;s signature header against it.</p>
            <CopyField value={secret.secret} label="signing secret" />
            <Button variant="ghost" size="sm" onClick={() => setSecret(null)}>
              I saved it
            </Button>
          </div>
        )}

        {list.loading && !list.data ? (
          <Loading />
        ) : list.error && !list.data ? (
          <LoadError message={list.error} onRetry={list.reload} />
        ) : endpoints.length === 0 ? (
          <EmptyState icon={Network} title="No endpoints" description="Add a URL to hear about new leads, replies, meetings and opt-outs the moment they happen." />
        ) : (
          <ul className="divide-y divide-border">
            {endpoints.map((e) => (
              <EndpointRow key={e.id} e={e} all={all} onChange={refresh} />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Recent deliveries" description="Failed deliveries retry on their own with backoff." flush action={<Button variant="ghost" size="sm" onClick={deliveries.reload}>Refresh</Button>}>
        {deliveries.loading && !deliveries.data ? (
          <Loading />
        ) : deliveries.error && !deliveries.data ? (
          <LoadError message={deliveries.error} onRetry={deliveries.reload} />
        ) : !deliveries.data?.deliveries.length ? (
          <p className="px-3 py-3 text-sm text-fg-tertiary">Nothing sent yet. Use Test on an endpoint to send a ping.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="twenty-table">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>State</th>
                  <th>Endpoint</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.data.deliveries.map((d) => (
                  <tr key={d.id}>
                    <td className="font-mono text-xs text-foreground">{d.event}</td>
                    <td>
                      <div className="flex items-center gap-1.5">
                        <Badge variant={STATE[d.state].variant}>{STATE[d.state].label}</Badge>
                        <span className="whitespace-nowrap text-xs text-fg-tertiary">
                          {d.lastStatus ? `HTTP ${d.lastStatus}` : ""}
                          {d.attempts > 1 ? ` · ${d.attempts} tries` : ""}
                        </span>
                        {d.lastError && d.state !== "delivered" && (
                          <span className="max-w-48 truncate text-xs text-fg-tertiary" title={d.lastError}>
                            {d.lastError}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="max-w-56 truncate font-mono text-xs text-fg-secondary">{endpoints.find((e) => e.id === d.endpointId)?.url ?? "Removed"}</td>
                    <td className="whitespace-nowrap text-right text-xs tabular-nums text-fg-tertiary">{ago(d.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

function EventPicker({ all, value, onChange }: { all: string[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="flex flex-wrap gap-1.5">
      <legend className="sr-only">Events</legend>
      {all.map((ev) => {
        const on = value.includes(ev);
        return (
          <Button key={ev} size="sm" variant={on ? "secondary" : "outline"} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== ev) : [...value, ev])}>
            {ev}
          </Button>
        );
      })}
    </fieldset>
  );
}

function EndpointRow({ e, all, onChange }: { e: Endpoint; all: string[]; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [events, setEvents] = useState(e.events);
  const [removeOpen, setRemoveOpen] = useState(false);

  async function patch(body: Record<string, unknown>, label: string) {
    setBusy(label);
    setMsg(null);
    const r = await api(`/api/webhook-endpoints/${e.id}`, { method: "PATCH", json: body });
    setBusy(null);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    onChange();
  }

  async function test() {
    setBusy("test");
    setMsg(null);
    const r = await api<{ delivery: Delivery | null }>(`/api/webhook-endpoints/${e.id}/test`, { method: "POST" });
    setBusy(null);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    const d = r.data.delivery;
    setMsg(
      d?.state === "delivered"
        ? { tone: "ok", text: `Ping delivered${d.lastStatus ? ` (HTTP ${d.lastStatus})` : ""}.` }
        : { tone: "error", text: `Ping not delivered${d?.lastStatus ? ` (HTTP ${d.lastStatus})` : ""}${d?.lastError ? `: ${d.lastError}` : "."}` },
    );
    onChange();
  }

  return (
    <li className="px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 basis-full truncate font-mono text-xs text-foreground sm:basis-auto sm:flex-1">{e.url}</span>
        <Badge variant="outline">{e.events.length ? `${e.events.length} events` : "All events"}</Badge>
        <Switch checked={e.active} aria-label={`Send to ${e.url}`} aria-busy={busy === "active"} onCheckedChange={(v) => patch({ active: v }, "active")} />
        <Button variant="outline" size="sm" onClick={test} disabled={!!busy || !e.active} aria-busy={busy === "test"}>
          {busy === "test" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Send className="size-4" />}
          Test
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setEditing((x) => !x)} aria-expanded={editing}>
          Events
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={() => setRemoveOpen(true)} aria-label={`Remove ${e.url}`}>
          <Delete className="size-4" />
        </Button>
      </div>
      {editing && (
        <div className="mt-2 space-y-2 rounded-2xl border border-border bg-surface p-2.5">
          <EventPicker all={all} value={events} onChange={setEvents} />
          <div className="flex justify-end">
            <Button size="sm" onClick={() => patch({ events }, "events").then(() => setEditing(false))} disabled={!!busy}>
              Save events
            </Button>
          </div>
        </div>
      )}
      {msg && (
        <div className="mt-1.5">
          <Note tone={msg.tone}>{msg.text}</Note>
        </div>
      )}
      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title="Remove this endpoint?"
        description="Scalar stops sending to it and deletes its delivery log."
        confirmLabel="Remove endpoint"
        destructive
        onConfirm={async () => {
          const r = await api(`/api/webhook-endpoints/${e.id}`, { method: "DELETE" });
          if (!r.ok) return r.error;
          playIconSound(Delete);
          onChange();
        }}
      />
    </li>
  );
}
