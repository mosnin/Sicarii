"use client";

// Settings > Inboxes: the operator's own sending inboxes (Gmail, Microsoft
// 365, SMTP), each with its cap, warmup and campaign limit, plus the domain
// deliverability check. Every write is a human session REST call.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Add, Delete, Edit, MailInbox, Pause, Send, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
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
import { ConfirmDialog, LoadError, Loading, Note, Section, api, ago, useLoad } from "./kit";

export type MailboxView = {
  id: string;
  provider: "GMAIL" | "MICROSOFT" | "SMTP" | "AGENTMAIL";
  email: string;
  displayName: string | null;
  status: "ACTIVE" | "PAUSED" | "ERROR";
  statusReason: string | null;
  dailyCap: number;
  warmupStartedAt: string | null;
  warmupStartSends: number;
  warmupDailyIncrease: number;
  campaignIds: string[];
  lastSyncedAt: string | null;
  syncPendingSince:string|null;
  readFailures:number;
  sentToday: number;
  capToday: number;
};

type Campaign = { id: string; name: string; status?: string };

const PROVIDER: Record<MailboxView["provider"], string> = { AGENTMAIL: "AgentMail", GMAIL: "Gmail", MICROSOFT: "Microsoft 365", SMTP: "SMTP" };
const STATUS: Record<MailboxView["status"], { label: string; variant: "success" | "secondary" | "destructive" }> = {
  ACTIVE: { label: "Sending", variant: "success" },
  PAUSED: { label: "Paused", variant: "secondary" },
  ERROR: { label: "Needs attention", variant: "destructive" },
};

const OAUTH_ERRORS: Record<string, string> = {
  access_denied: "You declined access, so no inbox was connected.",
  denied: "You declined access, so no inbox was connected.",
  invalid_state: "The sign-in expired or started in another browser. Try connecting again.",
  missing_code: "The provider did not send a sign-in code. Try connecting again.",
  no_refresh_token: "The provider did not grant offline access. Remove Scalar from your account's connected apps, then connect again.",
  connect_failed: "Connecting failed. Try again in a minute.",
  not_configured: "This sign-in is not set up on this deployment yet.",
};

/** The OAuth callback lands on ?tab=inboxes&connected=... or &error=... */
export type OAuthResult = { connected?: string | null; error?: string | null; email?: string | null };

function OAuthBanner({ connected, error, email }: OAuthResult) {
  const router = useRouter();
  if (!connected && !error) return null;
  const provider = connected === "gmail" ? "Gmail" : connected === "microsoft" ? "Microsoft 365" : connected;
  return (
    <div
      role={error ? "alert" : "status"}
      className={
        "flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3 py-2.5 text-sm " +
        (error ? "border-destructive/40 bg-tag-red-bg text-tag-red" : "border-border bg-tag-green-bg text-tag-green")
      }
    >
      <span>
        {error
          ? OAUTH_ERRORS[error] ?? `Connecting failed (${error}). Try again.`
          : `Connected ${email ?? "your inbox"} (${provider}). Scalar starts warming it up today.`}
      </span>
      <Button variant="ghost" size="sm" onClick={() => router.replace("/settings?tab=inboxes")}>
        Dismiss
      </Button>
    </div>
  );
}

export function InboxesSection({ oauth, admin }: { oauth?: OAuthResult; admin:boolean }) {
  const boxes = useLoad<{ mailboxes: MailboxView[] }>("/api/outreach/mailboxes");
  const campaigns = useLoad<{ campaigns: Campaign[] }>(admin ? "/api/outreach/campaigns" : null);
  const [smtpOpen, setSmtpOpen] = useState(false);
  const list = boxes.data?.mailboxes ?? [];
  if (!admin) return <Section title="Inboxes" description="A workspace admin connects and manages sending inboxes." flush>
    {boxes.error ? <LoadError message={boxes.error} onRetry={boxes.reload}/> : boxes.loading ? <Loading label="Loading inboxes"/> :
    list.length ? <ul className="divide-y divide-border">{list.map(box =>
      <li key={box.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
        <span className="min-w-0 break-all">{box.email}</span>
        <span className="text-fg-tertiary">{box.status.toLowerCase()} · {box.sentToday} of {box.capToday} sent today</span>
      </li>)}</ul> : <p className="p-3 text-sm text-fg-tertiary">No inbox connected.</p>}
    </Section>;

  return (
    <div className="space-y-8">
      <OAuthBanner {...oauth} />
      <Section
        title="Inboxes"
        description="Scalar sends from your own inboxes, inside each one's daily cap. New inboxes start with a lower daily limit."
        flush
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild>
              <a href="/api/mail-oauth/google/start">Connect Gmail</a>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <a href="/api/mail-oauth/microsoft/start">Connect Microsoft 365</a>
            </Button>
            <Button size="sm" variant="outline" asChild><Link href="/sales?view=domains">Set up AgentMail</Link></Button>
            <Button variant="outline" size="sm" onClick={() => setSmtpOpen(true)}>
              <Add className="size-4" />
              Connect SMTP
            </Button>
          </div>
        }
      >
        {boxes.loading && !boxes.data ? (
          <Loading label="Loading inboxes" />
        ) : boxes.error && !boxes.data ? (
          <LoadError message={boxes.error} onRetry={boxes.reload} />
        ) : list.length === 0 ? (
          <EmptyState
            icon={MailInbox}
            title="No inbox connected"
            description="Connect the inbox you send from. Nothing goes out until you approve it in the Outbox."
            action={
              <Button asChild>
                <a href="/api/mail-oauth/google/start">Connect Gmail</a>
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-border">
            {list.map((m) => (
              <InboxRow key={m.id} box={m} campaigns={campaigns.data?.campaigns ?? []} onChange={boxes.reload} />
            ))}
          </ul>
        )}
      </Section>

      <DeliverabilityCheck suggested={list[0]?.email.split("@")[1] ?? ""} />

      <SmtpDialog open={smtpOpen} onOpenChange={setSmtpOpen} onConnected={boxes.reload} />
    </div>
  );
}

function InboxRow({ box, campaigns, onChange }: { box: MailboxView; campaigns: Campaign[]; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const status = STATUS[box.status];
  const warming = Boolean(box.warmupStartedAt);

  async function patch(body: Record<string, unknown>, label: string, okText?: string) {
    setBusy(label);
    setMsg(null);
    const r = await api(`/api/outreach/mailboxes/${box.id}`, { method: "PATCH", json: body });
    setBusy(null);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    if (okText) setMsg({ tone: "ok", text: okText });
    onChange();
  }

  async function test() {
    setBusy("test");
    setMsg(null);
    const r = await api<{ ok: boolean; error?: string }>(`/api/outreach/mailboxes/${box.id}/test`, { method: "POST" });
    setBusy(null);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    setMsg(r.data.ok ? { tone: "ok", text: box.provider==="AGENTMAIL"?"Address and DNS verified. Sending status stays under your control.":"Connection verified." } : { tone: "error", text: r.data.error ?? "The connection failed." });
    onChange();
  }

  return (
    <li className="px-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">{box.displayName || box.email}</span>
            <Badge variant="outline">{PROVIDER[box.provider]}</Badge>
            <Badge variant={status.variant}>{status.label}</Badge>
            {warming && <Badge variant="primary">Warming up</Badge>}
          </div>
          <p className="mt-0.5 truncate text-xs text-fg-tertiary">
            {box.displayName ? `${box.email} · ` : ""}
            <span className="tabular-nums">
              {box.sentToday} of {box.capToday} sent today
            </span>
            {box.lastSyncedAt ? ` · read through ${ago(box.lastSyncedAt)}` : " · No complete read yet"}
          </p>
          {box.syncPendingSince && box.status==="ACTIVE" && <p className="mt-1 text-xs text-fg-secondary">
            {box.readFailures?"Read interrupted. Retrying the last page.":"Catching up on messages."} Outreach waits for reply checks.
          </p>}
          {box.provider==="AGENTMAIL" && <p className="mt-1 text-xs text-fg-secondary">Verified replies only. Excluded from campaigns.</p>}
          {box.statusReason && <p className="mt-1 text-xs text-destructive">{box.statusReason}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="outline" size="sm" onClick={test} disabled={!!busy} aria-busy={busy === "test"}>
            {busy === "test" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Send className="size-4" />}
            Test
          </Button>
          {box.status === "PAUSED" ? (
            <Button variant="outline" size="sm" onClick={() => patch({ status: "ACTIVE" }, "status", "Resumed.")} disabled={!!busy}>
              Resume
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => patch({ status: "PAUSED" }, "status", "Paused. Nothing sends from this inbox.")} disabled={!!busy}>
              <Pause className="size-4" />
              Pause
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => setEditing((e) => !e)} aria-expanded={editing}>
            <Edit className="size-4" />
            {editing ? "Close" : "Edit"}
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={() => setRemoveOpen(true)} aria-label={`Remove ${box.email}`}>
            <Delete className="size-4" />
          </Button>
        </div>
      </div>

      {msg && (
        <div className="mt-2">
          <Note tone={msg.tone}>{msg.text}</Note>
        </div>
      )}

      {editing && <InboxEditor box={box} campaigns={campaigns} busy={busy} onSave={patch} />}

      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={`Remove ${box.email}?`}
        description="Scalar forgets the login and stops sending and reading from this inbox. Emails it already sent stay on your contacts."
        confirmLabel="Remove inbox"
        destructive
        onConfirm={async () => {
          const r = await api(`/api/outreach/mailboxes/${box.id}`, { method: "DELETE" });
          if (!r.ok) return r.error;
          playIconSound(Delete);
          onChange();
        }}
      />
    </li>
  );
}

function InboxEditor({
  box,
  campaigns,
  busy,
  onSave,
}: {
  box: MailboxView;
  campaigns: Campaign[];
  busy: string | null;
  onSave: (body: Record<string, unknown>, label: string, okText?: string) => Promise<void>;
}) {
  const [name, setName] = useState(box.displayName ?? "");
  const [cap, setCap] = useState(String(box.dailyCap));
  const [start, setStart] = useState(String(box.warmupStartSends));
  const [inc, setInc] = useState(String(box.warmupDailyIncrease));
  const [limit, setLimit] = useState<string[]>(box.campaignIds);
  const warming = Boolean(box.warmupStartedAt);
  const num = (v: string) => Math.max(0, Math.trunc(Number(v) || 0));

  return (
    <div className="mt-3 space-y-3 rounded-2xl border border-border bg-surface p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm">
          <span className="text-fg-secondary">Name shown to recipients</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={box.email} maxLength={200} />
        </label>
        <label className="space-y-1.5 text-sm">
          <span className="text-fg-secondary">Daily cap (most it ever sends a day)</span>
          <Input type="number" min={0} max={2000} value={cap} onChange={(e) => setCap(e.target.value)} />
        </label>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm text-foreground">Warmup</p>
            <p className="text-xs text-fg-tertiary">
              {warming
                ? `On since ${ago(box.warmupStartedAt)}. Today's cap is ${box.capToday}.`
                : "Off. The inbox sends up to its daily cap from day one."}
            </p>
          </div>
          <Switch
            checked={warming}
            aria-label="Warmup"
            aria-busy={busy === "warmup"}
            onCheckedChange={(next) => onSave({ warmup: next ? "start" : "stop" }, "warmup", next ? "Warmup started." : "Warmup stopped.")}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm">
            <span className="text-fg-secondary">Sends on day one</span>
            <Input type="number" min={0} max={500} value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="space-y-1.5 text-sm">
            <span className="text-fg-secondary">More each day</span>
            <Input type="number" min={0} max={100} value={inc} onChange={(e) => setInc(e.target.value)} />
          </label>
        </div>
      </div>

      {box.provider!=="AGENTMAIL" && <fieldset className="space-y-1.5">
        <legend className="text-sm text-fg-secondary">Limit to campaigns</legend>
        <p className="text-xs text-fg-tertiary">None picked means any campaign may send from this inbox.</p>
        {campaigns.length === 0 ? (
          <p className="text-xs text-fg-tertiary">No campaigns yet.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {campaigns.map((c) => {
              const on = limit.includes(c.id);
              return (
                <Button
                  key={c.id}
                  size="sm"
                  variant={on ? "secondary" : "outline"}
                  aria-pressed={on}
                  onClick={() => setLimit((l) => (on ? l.filter((x) => x !== c.id) : [...l, c.id]))}
                >
                  {c.name}
                </Button>
              );
            })}
          </div>
        )}
      </fieldset>}

      <div className="flex justify-end">
        <Button
          size="sm"
          disabled={!!busy}
          aria-busy={busy === "save"}
          onClick={() =>
            onSave(
              {
                displayName: name.trim() || null,
                dailyCap: Math.min(2000, num(cap)),
                warmupStartSends: Math.min(500, num(start)),
                warmupDailyIncrease: Math.min(100, num(inc)),
                ...(box.provider==="AGENTMAIL"?{}:{campaignIds:limit}),
              },
              "save",
              "Saved.",
            )
          }
        >
          {busy === "save" && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          Save
        </Button>
      </div>
    </div>
  );
}

function SmtpDialog({ open, onOpenChange, onConnected }: { open: boolean; onOpenChange: (o: boolean) => void; onConnected: () => void }) {
  const empty = { email: "", displayName: "", smtpHost: "", smtpPort: "465", imapHost: "", imapPort: "993", user: "", pass: "", secure: true };
  const [f, setF] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    // Fresh form each time it opens.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setF(empty);
    setErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  const ready = f.email && f.smtpHost && f.imapHost && f.user && f.pass && Number(f.smtpPort) > 0 && Number(f.imapPort) > 0;

  async function connect() {
    if (!ready || busy) return;
    setBusy(true);
    setErr(null);
    const r = await api("/api/outreach/mailboxes", {
      method: "POST",
      json: {
        email: f.email.trim(),
        displayName: f.displayName.trim() || null,
        smtpHost: f.smtpHost.trim(),
        smtpPort: Number(f.smtpPort),
        imapHost: f.imapHost.trim(),
        imapPort: Number(f.imapPort),
        user: f.user,
        pass: f.pass,
        secure: f.secure,
      },
    });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    onConnected();
    onOpenChange(false);
  }

  const field = (label: string, k: keyof typeof empty, props: Omit<React.InputHTMLAttributes<HTMLInputElement>, "size"> = {}) => (
    <label className="space-y-1.5 text-sm">
      <span className="text-fg-secondary">{label}</span>
      <Input value={String(f[k])} onChange={set(k)} {...props} />
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={(d) => onOpenChange(d.open)}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Connect an SMTP inbox</DialogTitle>
          <DialogDescription>Scalar checks the login before saving it. The password is stored encrypted and never shown again.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {field("Email address", "email", { type: "email", placeholder: "you@company.com", autoComplete: "off" })}
            {field("Name shown (optional)", "displayName", { placeholder: "Alex from Acme" })}
            {field("SMTP host", "smtpHost", { placeholder: "smtp.company.com" })}
            {field("SMTP port", "smtpPort", { type: "number", min: 1, max: 65535 })}
            {field("IMAP host", "imapHost", { placeholder: "imap.company.com" })}
            {field("IMAP port", "imapPort", { type: "number", min: 1, max: 65535 })}
            {field("Username", "user", { autoComplete: "off" })}
            {field("Password or app password", "pass", { type: "password", autoComplete: "new-password" })}
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-fg-secondary">Use TLS</span>
            <Switch checked={f.secure} onCheckedChange={(v) => setF((p) => ({ ...p, secure: v }))} aria-label="Use TLS" />
          </div>
          <Note tone="error">{err}</Note>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={connect} disabled={!ready || busy} aria-busy={busy}>
            {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
            {busy ? "Checking login" : "Connect"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Report = {
  domain: string;
  verdict: "READY" | "NOT READY";
  reasons: string[];
  checks: Record<"mx" | "spf" | "dmarc" | "dkim" | "age" | "bounces", { ok: boolean; detail: string }>;
  checkedAt: string;
};

const CHECKS: { key: keyof Report["checks"]; label: string }[] = [
  { key: "mx", label: "MX" },
  { key: "spf", label: "SPF" },
  { key: "dkim", label: "DKIM" },
  { key: "dmarc", label: "DMARC" },
  { key: "age", label: "Domain age" },
  { key: "bounces", label: "Bounce rate" },
];

function DeliverabilityCheck({ suggested }: { suggested: string }) {
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const value = domain || suggested;

  async function check() {
    if (!value.trim() || busy) return;
    setBusy(true);
    setErr(null);
    const r = await api<{ report: Report }>(`/api/outreach/deliverability?domain=${encodeURIComponent(value.trim())}`);
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setReport(r.data.report);
  }

  return (
    <Section title="Deliverability check" description="Is a sending domain set up so mail lands in the inbox? Scalar reads its DNS records, age and your bounce rate.">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          value={value}
          onChange={(e) => setDomain(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && check()}
          placeholder="yourcompany.com"
          aria-label="Domain to check"
         
        />
        <Button variant="outline" onClick={check} disabled={!value.trim() || busy} aria-busy={busy}>
          {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          Check domain
        </Button>
      </div>
      <div className="mt-2">
        <Note tone="error">{err}</Note>
      </div>
      {report && (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">{report.domain}</span>
            <Badge variant={report.verdict === "READY" ? "success" : "destructive"}>{report.verdict === "READY" ? "Ready" : "Not ready"}</Badge>
            <span className="text-xs text-fg-tertiary">checked {ago(report.checkedAt)}</span>
          </div>
          {report.reasons.length > 0 && (
            <ul className="space-y-0.5 text-sm text-fg-secondary">
              {report.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
          <div className="overflow-x-auto rounded-2xl border border-border">
            <table className="twenty-table">
              <tbody>
                {CHECKS.map((c) => {
                  const res = report.checks[c.key];
                  return (
                    <tr key={c.key}>
                      <td className="w-28 text-fg-secondary">{c.label}</td>
                      <td className="w-24">
                        <Badge variant={res?.ok ? "success" : "destructive"}>{res?.ok ? "Pass" : "Fix"}</Badge>
                      </td>
                      <td className="text-fg-secondary">{res?.detail ?? "Not checked"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Section>
  );
}
