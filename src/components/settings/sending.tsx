"use client";

// Settings > Sending: the one pause switch, autopilot (typed confirm), and
// every knob of the outbound gate: office hours, caps, bounce limit, the
// legal footer, link and phone allowlists, signature, follow-ups and the
// writing rules. Saved with one PATCH of only what changed.

import { useMemo, useState } from "react";
import { Pause, SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog, LoadError, Loading, Note, Row, Section, api, ago, useLoad } from "./kit";

export type OutreachSettings = {
  sendingPaused: boolean;
  sendingPausedReason: string | null;
  sendingPausedAt: string | null;
  autopilot: boolean;
  autopilotSince: string | null;
  maxBounceRate: number;
  maxDailySends: number;
  sendWindowStart: number;
  sendWindowEnd: number;
  sendWindowDays: number[];
  defaultTimezone: string;
  sendToRisky: boolean;
  postalAddress: string | null;
  optOutLine: string;
  senderCountry: string;
  allowedLinkDomains: string[];
  allowedPhones: string[];
  sequenceLength: number;
  followUpDays: number[];
  followUps: boolean;
  requireTip: boolean;
  minFitScore: number;
  emailRules: string | null;
  humanizer: boolean;
  signatureHtml: string | null;
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SIGNATURE_MAX = 100_000;

function zones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
}

const lines = (v: string) =>
  v
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

export function SendingSection({admin}: {admin:boolean}) {
  const s = useLoad<{ settings: OutreachSettings }>("/api/outreach/settings");
  if (s.loading && !s.data) return <Section title="Sending" flush><Loading label="Loading sending settings" /></Section>;
  if (s.error && !s.data) return <Section title="Sending" flush><LoadError message={s.error} onRetry={s.reload} /></Section>;
  if (!s.data) return null;
  return (
    <div className="space-y-8">
      <SendingSwitch admin={admin} settings={s.data.settings} onChange={s.reload} />
      {admin ? <SendingForm settings={s.data.settings} onSaved={s.reload} /> : <Section title="Sending rules" description="You can pause sending or turn off autopilot. An Admetos workspace admin can edit rules or resume sending.">
         <div className="space-y-1 text-sm text-fg-secondary">
           <p>Sending hours {String(s.data.settings.sendWindowStart).padStart(2,"0")}:00 to {String(s.data.settings.sendWindowEnd).padStart(2,"0")}:00</p>
           <p>{s.data.settings.sendWindowDays.map(day => DAYS[day]).join(", ")}</p>
         </div>
       </Section>}
    </div>
  );
}

/* --------------------------- Pause and autopilot ------------------------- */

function SendingSwitch({ settings, onChange, admin }: { admin:boolean; settings: OutreachSettings; onChange: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [autoOnOpen, setAutoOnOpen] = useState(false);
  const [autoOffOpen, setAutoOffOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function pause() {
    setBusy(true);
    setErr(null);
    const r = await api("/api/outreach/sending", { method: "POST", json: { action: "pause", reason: reason.trim() || undefined } });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setReason("");
    onChange();
  }

  return (
    <Section title="Sending" description="Pause outbound email across all inboxes. Messages already accepted by a provider may still arrive." flush>
      <div className="divide-y divide-border">
        <Row label="Status" hint={settings.sendingPaused && settings.sendingPausedAt ? `Paused ${ago(settings.sendingPausedAt)}` : undefined}>
          {settings.sendingPaused ? (
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="warning">Paused</Badge>
              <span className="text-sm text-fg-secondary">{settings.sendingPausedReason}</span>
              <Button size="sm" className="ml-auto" disabled={!admin} onClick={() => setResumeOpen(true)}>
                Resume sending
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Badge variant="success" className="self-start sm:self-auto">Sending</Badge>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" maxLength={300} aria-label="Pause reason" className="sm:flex-1" />
              <Button variant="outline" size="sm" onClick={pause} disabled={busy} aria-busy={busy}>
                {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Pause className="size-4" />}
                Pause all sending
              </Button>
            </div>
          )}
          <div className="mt-1.5">
            <Note tone="error">{err}</Note>
          </div>
        </Row>
        <Row
          label="Autopilot"
          hint={settings.autopilot && settings.autopilotSince ? `On since ${ago(settings.autopilotSince)}` : "Off: every email waits for your click"}
        >
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm text-fg-secondary">
              On, Scalar approves first emails and follow-ups that pass every check and sends them without your click. Replies and lead answers always wait for you.
            </p>
            <Switch
              disabled={!admin && !settings.autopilot}
              checked={settings.autopilot}
              aria-label="Autopilot"
              onCheckedChange={(next) => (next ? setAutoOnOpen(true) : setAutoOffOpen(true))}
            />
          </div>
          <div className="mt-1.5">
            <Note tone="muted">{note}</Note>
          </div>
        </Row>
      </div>

      <ConfirmDialog
        open={resumeOpen}
        onOpenChange={setResumeOpen}
        title="Resume sending?"
        description="Approved emails start going out again inside office hours and each inbox's cap."
        confirmLabel="Resume sending"
        onConfirm={async () => {
          const r = await api("/api/outreach/sending", { method: "POST", json: { action: "resume" } });
          if (!r.ok) return r.error;
          onChange();
        }}
      />
      <ConfirmDialog
        open={autoOnOpen}
        onOpenChange={setAutoOnOpen}
        title="Turn on autopilot?"
        description="Emails will go out without your click when they pass the gate and the review. You can turn it off any time; unsent emails come back to you."
        confirmLabel="Turn on autopilot"
        word="autopilot"
        onConfirm={async () => {
          const r = await api("/api/outreach/settings/autopilot", { method: "POST", json: { on: true, confirm: "autopilot" } });
          if (!r.ok) return r.error;
          setNote("Autopilot is on.");
          onChange();
        }}
      />
      <ConfirmDialog
        open={autoOffOpen}
        onOpenChange={setAutoOffOpen}
        title="Turn off autopilot?"
        description="Every unsent email autopilot approved goes back to the Outbox to wait for you."
        confirmLabel="Turn off autopilot"
        onConfirm={async () => {
          const r = await api<{ pulledBack: number }>("/api/outreach/settings/autopilot", { method: "POST", json: { on: false } });
          if (!r.ok) return r.error;
          setNote(r.data.pulledBack ? `Autopilot is off. ${r.data.pulledBack} emails came back to the Outbox.` : "Autopilot is off.");
          onChange();
        }}
      />
    </Section>
  );
}

/* ------------------------------ The knobs ------------------------------- */

type Draft = {
  sendWindowStart: string;
  sendWindowEnd: string;
  sendWindowDays: number[];
  defaultTimezone: string;
  maxDailySends: string;
  sendToRisky: boolean;
  maxBounceRate: string; // percent
  postalAddress: string;
  optOutLine: string;
  senderCountry: string;
  allowedLinkDomains: string;
  allowedPhones: string;
  signatureHtml: string;
  followUps: boolean;
  sequenceLength: string;
  followUpDays: string;
  requireTip: boolean;
  minFitScore: string;
  humanizer: boolean;
  emailRules: string;
};

function toDraft(s: OutreachSettings): Draft {
  return {
    sendWindowStart: String(s.sendWindowStart),
    sendWindowEnd: String(s.sendWindowEnd),
    sendWindowDays: s.sendWindowDays,
    defaultTimezone: s.defaultTimezone,
    maxDailySends: String(s.maxDailySends),
    sendToRisky: s.sendToRisky,
    maxBounceRate: String(Math.round(s.maxBounceRate * 1000) / 10),
    postalAddress: s.postalAddress ?? "",
    optOutLine: s.optOutLine,
    senderCountry: s.senderCountry,
    allowedLinkDomains: s.allowedLinkDomains.join("\n"),
    allowedPhones: s.allowedPhones.join("\n"),
    signatureHtml: s.signatureHtml ?? "",
    followUps: s.followUps,
    sequenceLength: String(s.sequenceLength),
    followUpDays: s.followUpDays.join(", "),
    requireTip: s.requireTip,
    minFitScore: String(s.minFitScore),
    humanizer: s.humanizer,
    emailRules: s.emailRules ?? "",
  };
}

/** The PATCH body: only fields that changed, in the route's types. */
function toPatch(d: Draft, s: OutreachSettings): Record<string, unknown> {
  const next: Record<string, unknown> = {
    sendWindowStart: Number(d.sendWindowStart),
    sendWindowEnd: Number(d.sendWindowEnd),
    sendWindowDays: [...d.sendWindowDays].sort(),
    defaultTimezone: d.defaultTimezone.trim(),
    maxDailySends: Math.trunc(Number(d.maxDailySends)),
    sendToRisky: d.sendToRisky,
    maxBounceRate: Number(d.maxBounceRate) / 100,
    postalAddress: d.postalAddress.trim() || null,
    optOutLine: d.optOutLine.trim(),
    senderCountry: d.senderCountry.trim().toUpperCase(),
    allowedLinkDomains: lines(d.allowedLinkDomains).map((x) => x.toLowerCase()),
    allowedPhones: lines(d.allowedPhones),
    signatureHtml: d.signatureHtml.trim() || null,
    followUps: d.followUps,
    sequenceLength: Math.trunc(Number(d.sequenceLength)),
    followUpDays: lines(d.followUpDays).map((x) => Math.trunc(Number(x))),
    requireTip: d.requireTip,
    minFitScore: Math.trunc(Number(d.minFitScore)),
    humanizer: d.humanizer,
    emailRules: d.emailRules.trim() || null,
  };
  const before: Record<string, unknown> = { ...s, sendWindowDays: [...s.sendWindowDays].sort() };
  return Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k])));
}

function validate(d: Draft): string | null {
  const start = Number(d.sendWindowStart);
  const end = Number(d.sendWindowEnd);
  if (!(start >= 0 && end <= 24 && start < end)) return "Office hours must start before they end (0 to 24).";
  if (d.sendWindowDays.length === 0) return "Pick at least one sending day.";
  const bounce = Number(d.maxBounceRate);
  if (!(bounce >= 0.5 && bounce <= 50)) return "Max bounce rate must be between 0.5% and 50%.";
  const seq = Number(d.sequenceLength);
  if (!(seq >= 1 && seq <= 10)) return "Sequence length must be 1 to 10 emails.";
  const days = lines(d.followUpDays).map(Number);
  if (days.some((x) => !(x >= 1 && x <= 60))) return "Follow-up days are numbers from 1 to 60.";
  if (!d.optOutLine.trim()) return "The opt-out line can't be empty.";
  if (d.senderCountry.trim().length !== 2) return "Sender country is a two-letter code, like US.";
  if (d.signatureHtml.length > SIGNATURE_MAX) return "The signature is over 100 KB.";
  return null;
}

function SendingForm({ settings, onSaved }: { settings: OutreachSettings; onSaved: () => void }) {
  const [d, setD] = useState<Draft>(() => toDraft(settings));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const tz = useMemo(() => zones(), []);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));
  const text = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(k, e.target.value as never);
  const patch = toPatch(d, settings);
  const dirty = Object.keys(patch).length > 0;
  const sigBytes = new Blob([d.signatureHtml]).size;

  async function save() {
    const bad = validate(d);
    if (bad) return setMsg({ tone: "error", text: bad });
    setBusy(true);
    setMsg(null);
    const r = await api("/api/outreach/settings", { method: "PATCH", json: patch });
    setBusy(false);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    setMsg({ tone: "ok", text: "Saved." });
    onSaved();
  }

  const footer = [d.postalAddress.trim(), d.optOutLine.trim()].filter(Boolean).join("\n");

  return (
    <div className="space-y-8">
      <Section title="Office hours and limits" description="When Scalar may send, in each recipient's time zone when it knows it." flush>
        <div className="divide-y divide-border">
          <Row label="Hours" hint="24-hour clock, recipient's time">
            <div className="flex items-center gap-2">
              <Input type="number" min={0} max={23} value={d.sendWindowStart} onChange={text("sendWindowStart")} aria-label="Start hour" className="w-20" />
              <span className="text-fg-tertiary">to</span>
              <Input type="number" min={1} max={24} value={d.sendWindowEnd} onChange={text("sendWindowEnd")} aria-label="End hour" className="w-20" />
            </div>
          </Row>
          <Row label="Days">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Sending days">
              {DAYS.map((day, i) => {
                const on = d.sendWindowDays.includes(i);
                return (
                  <Button
                    key={day}
                    size="sm"
                    variant={on ? "secondary" : "outline"}
                    aria-pressed={on}
                    onClick={() => set("sendWindowDays", on ? d.sendWindowDays.filter((x) => x !== i) : [...d.sendWindowDays, i])}
                    className="w-11"
                  >
                    {day}
                  </Button>
                );
              })}
            </div>
          </Row>
          <Row label="Default time zone" hint="Used when the recipient's zone is unknown">
            <Input list="scalar-zones" value={d.defaultTimezone} onChange={text("defaultTimezone")} className="sm:max-w-xs" aria-label="Default time zone" />
            <datalist id="scalar-zones">
              {tz.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </Row>
          <Row label="Max sends a day" hint="Across every inbox">
            <Input type="number" min={0} max={5000} value={d.maxDailySends} onChange={text("maxDailySends")} className="w-28" />
          </Row>
          <Row label="Max bounce rate" hint="Sending pauses itself above this">
            <div className="flex items-center gap-2">
              <Input type="number" min={0.5} max={50} step={0.5} value={d.maxBounceRate} onChange={text("maxBounceRate")} className="w-24" aria-label="Max bounce rate percent" />
              <span className="text-fg-tertiary">%</span>
            </div>
          </Row>
          <Row label="Send to risky addresses" hint="Catch-all or unverifiable inboxes">
            <Switch checked={d.sendToRisky} onCheckedChange={(v) => set("sendToRisky", v)} aria-label="Send to risky addresses" />
          </Row>
        </div>
      </Section>

      <Section title="Footer and links" description="What every email carries, and the only links and numbers Scalar may put in one." flush>
        <div className="divide-y divide-border">
          <Row label="Postal address" hint="Required for cold email in many countries">
            <Textarea value={d.postalAddress} onChange={text("postalAddress")} rows={2} maxLength={500} placeholder="Acme Inc, 1 Main St, Springfield" />
          </Row>
          <Row label="Opt-out line">
            <Input value={d.optOutLine} onChange={text("optOutLine")} maxLength={300} />
          </Row>
          <Row label="Sender country" hint="Two letters; drives the legal check">
            <Input value={d.senderCountry} onChange={text("senderCountry")} maxLength={2} className="w-20" aria-label="Sender country" />
          </Row>
          <Row label="Footer preview">
            <p className="whitespace-pre-wrap rounded-lg border border-border bg-surface px-2.5 py-2 text-xs text-fg-secondary">
              {footer || "Add a postal address and an opt-out line."}
            </p>
          </Row>
          <Row label="Allowed link domains" hint="One per line. Others are refused.">
            <Textarea value={d.allowedLinkDomains} onChange={text("allowedLinkDomains")} rows={3} placeholder={"yourcompany.com\ncal.com"} />
          </Row>
          <Row label="Allowed phone numbers" hint="One per line">
            <Textarea value={d.allowedPhones} onChange={text("allowedPhones")} rows={2} placeholder="+1 555 010 0000" />
          </Row>
          <Row label="Signature (HTML)" hint={`${Math.ceil(sigBytes / 1024)} KB of 100 KB`}>
            <Textarea value={d.signatureHtml} onChange={text("signatureHtml")} rows={4} placeholder="<p>Alex Doe<br>Acme</p>" />
            {sigBytes > SIGNATURE_MAX && <p className="mt-1 text-xs text-destructive">Over 100 KB. Use a hosted logo instead of an inline image.</p>}
            {d.signatureHtml.trim() && (
              <div className="mt-2">
                <p className="mb-1 text-xs text-fg-tertiary">Preview</p>
                {/* Sandboxed: no scripts, no same-origin access. */}
                <iframe title="Signature preview" sandbox="" srcDoc={d.signatureHtml} className="h-28 w-full rounded-lg border border-border bg-white" />
              </div>
            )}
          </Row>
        </div>
      </Section>

      <Section title="Sequences and writing" description="How many emails a contact gets, and the rules Scalar writes by." flush>
        <div className="divide-y divide-border">
          <Row label="Follow-ups">
            <Switch checked={d.followUps} onCheckedChange={(v) => set("followUps", v)} aria-label="Follow-ups" />
          </Row>
          <Row label="Emails in a sequence" hint="First email included">
            <Input type="number" min={1} max={10} value={d.sequenceLength} onChange={text("sequenceLength")} className="w-20" disabled={!d.followUps} />
          </Row>
          <Row label="Days between emails" hint="Comma separated, like 3, 5">
            <Input value={d.followUpDays} onChange={text("followUpDays")} className="w-40" disabled={!d.followUps} />
          </Row>
          <Row label="Require a tip" hint="Every first email gives the reader something useful">
            <Switch checked={d.requireTip} onCheckedChange={(v) => set("requireTip", v)} aria-label="Require a tip" />
          </Row>
          <Row label="Min fit score" hint="0 to 100; lower-fit companies are skipped">
            <Input type="number" min={0} max={100} value={d.minFitScore} onChange={text("minFitScore")} className="w-20" />
          </Row>
          <Row label="Humanizer" hint="A last pass that removes machine-sounding phrasing">
            <Switch checked={d.humanizer} onCheckedChange={(v) => set("humanizer", v)} aria-label="Humanizer" />
          </Row>
          <Row label="Your email rules" hint="Plain words Scalar follows in every email">
            <Textarea value={d.emailRules} onChange={text("emailRules")} rows={4} maxLength={10000} placeholder="Never mention pricing. Sign off with first name only." />
          </Row>
        </div>
      </Section>

      {(dirty || msg) && (
      <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-3 rounded-2xl border border-border bg-background/95 px-3 py-2 shadow-lg backdrop-blur">
        {msg ? <Note tone={msg.tone}>{msg.text}</Note> : <Note tone="muted">{dirty ? "Unsaved changes" : "All saved"}</Note>}
        <Button variant="outline" size="sm" onClick={() => setD(toDraft(settings))} disabled={!dirty || busy}>
          Discard
        </Button>
        <Button size="sm" onClick={save} disabled={!dirty || busy} aria-busy={busy}>
          {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          Save changes
        </Button>
      </div>
      )}
    </div>
  );
}
