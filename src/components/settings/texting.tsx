"use client";

// Settings > Texting: connect the workspace's own Twilio account, show the
// inbound webhook to paste into Twilio, and look up a number's consent.

import { useState } from "react";
import { Search, SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog, CopyField, LoadError, Loading, Note, Row, Section, ago, api, useLoad } from "./kit";

type Status = { configured: false } | { configured: true; accountSid: string; fromNumber: string; webhookUrl: string };
type Consent = {
  phone: string;
  allowed: boolean;
  blocks: { code: string; message: string }[];
  consent: "granted" | "revoked" | "none";
  timeZone: string;
  localHour: number | null;
  history: { id: string; state: string; source: string; evidence: string | null; createdAt: string }[];
};

export function TextingSection() {
  const status = useLoad<Status>("/api/texting/settings");
  return (
    <div className="space-y-8">
      <Section title="Texting" description="Text from your own Twilio number. Scalar only texts people who gave consent, inside their daytime hours." flush>
        {status.loading && !status.data ? (
          <Loading />
        ) : status.error && !status.data ? (
          <LoadError message={status.error} onRetry={status.reload} />
        ) : status.data?.configured ? (
          <Connected s={status.data} onChange={status.reload} />
        ) : (
          <ConnectForm onConnected={status.reload} />
        )}
      </Section>
      <ConsentLookup />
    </div>
  );
}

function Connected({ s, onChange }: { s: Extract<Status, { configured: true }>; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="divide-y divide-border">
      <Row label="Status">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="success">Connected</Badge>
          <span className="text-sm text-fg-secondary">
            {s.fromNumber} · account {s.accountSid}
          </span>
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => setOpen(true)}>
            Disconnect
          </Button>
        </div>
      </Row>
      <Row label="Inbound webhook" hint='Paste into your Twilio number, "A message comes in", HTTP POST'>
        <CopyField value={s.webhookUrl} label="inbound webhook URL" />
      </Row>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Disconnect Twilio?"
        description="Scalar stops sending and receiving texts. Past texts and consent records stay."
        confirmLabel="Disconnect"
        destructive
        onConfirm={async () => {
          const r = await api("/api/texting/settings", { method: "DELETE" });
          if (!r.ok) return r.error;
          onChange();
        }}
      />
    </div>
  );
}

function ConnectForm({ onConnected }: { onConnected: () => void }) {
  const [sid, setSid] = useState("");
  const [token, setToken] = useState("");
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ready = sid.trim() && token.trim() && from.trim();

  async function connect() {
    if (!ready || busy) return;
    setBusy(true);
    setErr(null);
    const r = await api("/api/texting/settings", { method: "PUT", json: { accountSid: sid.trim(), authToken: token.trim(), fromNumber: from.trim() } });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setToken("");
    onConnected();
  }

  return (
    <div className="divide-y divide-border">
      <Row label="Account SID">
        <Input value={sid} onChange={(e) => setSid(e.target.value)} placeholder="AC..." autoComplete="off" />
      </Row>
      <Row label="Auth token" hint="Stored encrypted, never shown again">
        <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="new-password" />
      </Row>
      <Row label="From number">
        <Input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="+15550100000" className="sm:max-w-xs" />
      </Row>
      <div className="flex flex-wrap items-center justify-end gap-2 px-3 py-2.5">
        <span className="mr-auto">
          <Note tone="error">{err}</Note>
        </span>
        <Button onClick={connect} disabled={!ready || busy} aria-busy={busy}>
          {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          {busy ? "Checking with Twilio" : "Connect Twilio"}
        </Button>
      </div>
    </div>
  );
}

function ConsentLookup() {
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<Consent | null>(null);

  async function look() {
    if (!phone.trim() || busy) return;
    setBusy(true);
    setErr(null);
    const r = await api<Consent>(`/api/texting/consent?phone=${encodeURIComponent(phone.trim())}`);
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setRes(r.data);
  }

  return (
    <Section title="Consent lookup" description="May Scalar text this number right now, and on what record.">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input value={phone} onChange={(e) => setPhone(e.target.value)} onKeyDown={(e) => e.key === "Enter" && look()} placeholder="+15550100000" aria-label="Phone number" />
        <Button variant="outline" onClick={look} disabled={!phone.trim() || busy} aria-busy={busy}>
          {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Search className="size-4" />}
          Look up
        </Button>
      </div>
      <div className="mt-2">
        <Note tone="error">{err}</Note>
      </div>
      {res && (
        <div className="mt-3 space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-foreground">{res.phone}</span>
            <Badge variant={res.allowed ? "success" : "destructive"}>{res.allowed ? "May text now" : "Blocked"}</Badge>
            <Badge variant="outline">Consent {res.consent}</Badge>
            {res.localHour != null && (
              <span className="text-xs text-fg-tertiary">
                {res.localHour}:00 there ({res.timeZone})
              </span>
            )}
          </div>
          {res.blocks.map((b) => (
            <p key={b.code} className="text-fg-secondary">
              {b.message}
            </p>
          ))}
          {res.history.length > 0 ? (
            <ul className="divide-y divide-border rounded-2xl border border-border">
              {res.history.map((h) => (
                <li key={h.id} className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-xs">
                  <Badge variant={h.state === "granted" ? "success" : "secondary"}>{h.state}</Badge>
                  <span className="text-fg-secondary">{h.source.replace(/_/g, " ")}</span>
                  {h.evidence && <span className="min-w-0 flex-1 truncate text-fg-tertiary" title={h.evidence}>{h.evidence}</span>}
                  <span className="ml-auto tabular-nums text-fg-tertiary">{ago(h.createdAt)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-fg-tertiary">No consent record for this number.</p>
          )}
        </div>
      )}
    </Section>
  );
}
