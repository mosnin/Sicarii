"use client";

/**
 * Inbound > Texts. Threads by phone number over the workspace's own Twilio.
 * Every outgoing text is a draft first; only a person sends it, here, after
 * the consent gate (recorded consent, never-contact list, quiet hours) passes
 * again. Consent is append-only: a person records a grant with evidence, or a
 * withdrawal. A STOP reply revokes on its own.
 */

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { Add, ArrowLeft, Call, Delete, Edit, Send, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { api, ErrorLine, Field, Panel, selectClass, timeAgo } from "./inbound-shared";

export type TextItem = {
  id: string;
  contactId: string | null;
  direction: "INBOUND" | "OUTBOUND";
  phone: string;
  body: string;
  status: string;
  error: string | null;
  sentAt: string | null;
  createdAt: string;
};

type ConsentState = {
  phone: string;
  allowed: boolean;
  consent: "granted" | "revoked" | "none";
  blocks: { code: string; message: string }[];
  timeZone: string;
  localHour: number | null;
  history: { id: string; state: string; source: string; evidence: string | null; createdAt: string }[];
};

const MAX_TEXT = 1600;

export function InboundTexts({
  configured,
  fromNumber,
  initialTexts,
}: {
  configured: boolean;
  fromNumber: string | null;
  initialTexts: TextItem[];
}) {
  const [texts, setTexts] = useState(initialTexts);
  const [selected, setSelected] = useState<string | null>(null);
  const [newNumber, setNewNumber] = useState("");
  const [composingNew, setComposingNew] = useState(false);

  const threads = useMemo(() => {
    const map = new Map<string, TextItem[]>();
    for (const t of texts) {
      const list = map.get(t.phone) ?? [];
      list.push(t);
      map.set(t.phone, list);
    }
    return [...map.entries()]
      .map(([phone, list]) => ({
        phone,
        list: [...list].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt)),
        latest: list[0],
        drafts: list.filter((t) => t.direction === "OUTBOUND" && t.status === "draft").length,
      }))
      .sort((a, b) => +new Date(b.latest.createdAt) - +new Date(a.latest.createdAt));
  }, [texts]);

  if (!configured) {
    return (
      <Panel title="Texts">
        <EmptyState
          icon={Call}
          title="Texting is not connected"
          description="Connect your own Twilio account and number in Settings, under Texting. Scalar drafts texts; you approve and send each one."
          action={
            <Button size="sm" variant="outline" asChild>
              <Link href="/settings?tab=texting">Open Settings</Link>
            </Button>
          }
        />
      </Panel>
    );
  }

  const thread = selected ? (threads.find((t) => t.phone === selected) ?? { phone: selected, list: [], latest: null, drafts: 0 }) : null;

  const reload = async () => {
    try {
      const d = await api<{ texts: TextItem[] }>("/api/texting/messages?limit=200");
      setTexts(d.texts);
    } catch {
      /* the list stays as it was; the action that called this already shows its own result */
    }
  };

  async function openNew(e: FormEvent) {
    e.preventDefault();
    const raw = newNumber.trim();
    if (!raw) return;
    setSelected(raw.replace(/[^\d+]/g, ""));
    setComposingNew(false);
    setNewNumber("");
  }

  return (
    <Panel
      title="Texts"
      meta={
        <>
          {fromNumber ? <span className="text-xs text-fg-tertiary">Sending from {fromNumber}</span> : null}
          <Button size="sm" variant="outline" onClick={() => setComposingNew((v) => !v)}>
            <Add className="size-4" /> New text
          </Button>
        </>
      }
    >
      {composingNew ? (
        <form onSubmit={openNew} className="flex flex-wrap items-end gap-2 border-b border-border px-3 py-2">
          <Field label="Phone number">
            <Input value={newNumber} onChange={(e) => setNewNumber(e.target.value)} placeholder="+15551234567" className="w-56" autoFocus />
          </Field>
          <Button size="sm" type="submit" disabled={!newNumber.trim()}>
            Open
          </Button>
        </form>
      ) : null}

      {threads.length === 0 && !thread ? (
        <EmptyState
          icon={Call}
          title="No texts yet"
          description="Replies to your Twilio number show up here. To text someone, record their consent first, then write a draft."
          action={
            <Button size="sm" variant="outline" onClick={() => setComposingNew(true)}>
              <Add className="size-4" /> New text
            </Button>
          }
        />
      ) : (
        <div className="grid md:min-h-[420px] md:grid-cols-[minmax(200px,260px)_1fr]">
          <ul className={cn("divide-y divide-border md:border-r md:border-border", thread && "max-md:hidden")}>
            {threads.map((t) => (
              <li key={t.phone}>
                <button
                  type="button"
                  onClick={() => setSelected(t.phone)}
                  aria-current={selected === t.phone ? "true" : undefined}
                  className={cn(
                    "block w-full px-3 py-2 text-left transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none",
                    selected === t.phone && "bg-pressed",
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-foreground tabular-nums">{t.phone}</span>
                    <span className="shrink-0 text-xs text-fg-light">{timeAgo(t.latest.createdAt)}</span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5">
                    <span className="truncate text-xs text-fg-tertiary">
                      {t.latest.direction === "OUTBOUND" ? "You: " : ""}
                      {t.latest.body}
                    </span>
                    {t.drafts > 0 ? <Badge variant="warning" className="shrink-0">{t.drafts} draft{t.drafts === 1 ? "" : "s"}</Badge> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {thread ? (
            <Thread key={thread.phone} phone={thread.phone} list={thread.list} onBack={() => setSelected(null)} onChange={reload} />
          ) : (
            <p className="hidden items-center justify-center p-6 text-sm text-fg-tertiary md:flex">Pick a number to see the thread.</p>
          )}
        </div>
      )}
    </Panel>
  );
}

function Thread({ phone, list, onBack, onChange }: { phone: string; list: TextItem[]; onBack: () => void; onChange: () => Promise<void> }) {
  const [consent, setConsent] = useState<ConsentState | null>(null);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadConsent = useCallback(async () => {
    setConsentError(null);
    try {
      setConsent(await api<ConsentState>(`/api/texting/consent?phone=${encodeURIComponent(phone)}`));
    } catch (e) {
      setConsentError((e as Error).message);
    }
  }, [phone]);

  useEffect(() => {
    // Reading the consent gate for this number is syncing with the server.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadConsent();
  }, [loadConsent]);

  const hardBlocks = consent?.blocks.filter((b) => b.code !== "quiet_hours") ?? [];

  async function writeDraft(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/texting/messages", { method: "POST", json: { phone: consent?.phone ?? phone, body: draft } });
      setDraft("");
      await onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <Button size="icon-sm" variant="ghost" className="md:hidden" onClick={onBack} aria-label="Back to threads">
          <ArrowLeft className="size-4" />
        </Button>
        <span className="text-sm font-medium tabular-nums text-foreground">{consent?.phone ?? phone}</span>
        {consent ? <ConsentBadge state={consent.consent} /> : null}
      </div>

      <ConsentPanel phone={consent?.phone ?? phone} consent={consent} error={consentError} onChange={loadConsent} />

      <ol className="flex-1 space-y-2 px-3 py-3" aria-label="Messages">
        {list.length === 0 ? <li className="text-sm text-fg-tertiary">No messages with this number yet.</li> : null}
        {list.map((t) => (
          <Message key={t.id} text={t} onChange={onChange} sendBlocked={consent && !consent.allowed ? consent.blocks.map((b) => b.message).join(" ") : null} />
        ))}
      </ol>

      <form onSubmit={writeDraft} className="space-y-2 border-t border-border px-3 py-3">
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={3}
          maxLength={MAX_TEXT}
          placeholder={hardBlocks.length ? "Texting is blocked for this number (see above)." : "Write a draft. It waits here until you send it."}
          disabled={busy || hardBlocks.length > 0}
          aria-label="Draft a text"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs tabular-nums text-fg-tertiary">
            {[...draft].length} / {MAX_TEXT}
          </span>
          <Button size="sm" variant="outline" type="submit" disabled={busy || !draft.trim() || hardBlocks.length > 0}>
            {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Edit className="size-4" />}
            Save draft
          </Button>
        </div>
        <ErrorLine message={error} />
      </form>
    </div>
  );
}

function ConsentBadge({ state }: { state: ConsentState["consent"] }) {
  if (state === "granted") return <Badge variant="success">Consent granted</Badge>;
  if (state === "revoked") return <Badge variant="destructive">Consent withdrawn</Badge>;
  return <Badge variant="secondary">No consent recorded</Badge>;
}

function ConsentPanel({
  phone,
  consent,
  error,
  onChange,
}: {
  phone: string;
  consent: ConsentState | null;
  error: string | null;
  onChange: () => Promise<void>;
}) {
  const [mode, setMode] = useState<"grant" | "revoke" | null>(null);
  const [source, setSource] = useState<"form" | "manual" | "import">("manual");
  const [evidence, setEvidence] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!mode) return;
    setBusy(true);
    setErr(null);
    try {
      await api("/api/texting/consent", {
        method: "POST",
        json: mode === "grant" ? { action: "grant", phone, source, evidence } : { action: "revoke", phone, ...(evidence.trim() ? { evidence } : {}) },
      });
      setMode(null);
      setEvidence("");
      await onChange();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (error) return <div className="border-b border-border px-3 py-2"><ErrorLine message={error} /></div>;
  if (!consent) return <p className="border-b border-border px-3 py-2 text-xs text-fg-tertiary">Checking consent...</p>;

  return (
    <div className="space-y-2 border-b border-border bg-surface px-3 py-2">
      {consent.blocks.length === 0 ? (
        <p className="text-xs text-fg-secondary">
          Clear to text. It is {consent.localHour}:00 for them ({consent.timeZone}).
        </p>
      ) : (
        <ul className="space-y-0.5">
          {consent.blocks.map((b) => (
            <li key={b.code} className="text-xs text-fg-secondary">
              <span className="font-medium text-foreground">{b.code === "quiet_hours" ? "Waits: " : "Blocked: "}</span>
              {b.message}
            </li>
          ))}
        </ul>
      )}
      {consent.history[0] ? (
        <p className="text-xs text-fg-tertiary">
          Last record: {consent.history[0].state} by {consent.history[0].source.replace("_", " ")} {timeAgo(consent.history[0].createdAt)}
          {consent.history[0].evidence ? `, "${consent.history[0].evidence.slice(0, 80)}"` : ""}
        </p>
      ) : null}

      {mode ? (
        <form onSubmit={submit} className="space-y-2">
          {mode === "grant" ? (
            <div className="flex flex-wrap gap-2">
              <Field label="Where it came from">
                <select value={source} onChange={(e) => setSource(e.target.value as typeof source)} className={selectClass}>
                  <option value="manual">They told me</option>
                  <option value="form">A form</option>
                  <option value="import">An import</option>
                </select>
              </Field>
            </div>
          ) : null}
          <Field label={mode === "grant" ? "Evidence (required)" : "Note (optional)"}>
            <Input
              value={evidence}
              onChange={(e) => setEvidence(e.target.value)}
              maxLength={4000}
              placeholder={mode === "grant" ? "Ticked the SMS box on the demo form, 3 Dec" : "Asked on a call to stop texting"}
            />
          </Field>
          <ErrorLine message={err} />
          <div className="flex gap-2">
            <Button size="sm" type="submit" variant={mode === "revoke" ? "outline" : "default"} disabled={busy || (mode === "grant" && !evidence.trim())}>
              {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
              {mode === "grant" ? "Record consent" : "Record withdrawal"}
            </Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => setMode(null)} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {consent.consent !== "granted" ? (
            <Button size="sm" variant="outline" onClick={() => setMode("grant")}>
              Record consent
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setMode("revoke")}>
              Record withdrawal
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Message({ text, onChange, sendBlocked }: { text: TextItem; onChange: () => Promise<void>; sendBlocked: string | null }) {
  const outbound = text.direction === "OUTBOUND";
  const isDraft = outbound && text.status === "draft";
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(text.body);
  const [busy, setBusy] = useState<"send" | "discard" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(kind: "send" | "discard" | "save") {
    setBusy(kind);
    setError(null);
    try {
      if (kind === "send") {
        await api(`/api/texting/messages/${text.id}/send`, { method: "POST" });
        playIconSound(Send);
      } else if (kind === "discard") {
        await api(`/api/texting/messages/${text.id}`, { method: "DELETE" });
      } else {
        await api(`/api/texting/messages/${text.id}`, { method: "PATCH", json: { body } });
        setEditing(false);
      }
      await onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className={cn("flex flex-col", outbound ? "items-end" : "items-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-[8px] border px-3 py-2 text-sm",
          outbound ? "border-border bg-surface-2 text-foreground" : "border-border bg-background text-foreground",
          isDraft && "border-dashed border-border-strong bg-background",
        )}
      >
        {editing ? (
          <div className="space-y-2">
            <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={MAX_TEXT} aria-label="Edit draft" />
            <div className="flex justify-end gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => { setBody(text.body); setEditing(false); }} disabled={!!busy}>
                Cancel
              </Button>
              <Button size="sm" variant="outline" onClick={() => run("save")} disabled={!!busy || !body.trim()}>
                Save
              </Button>
            </div>
          </div>
        ) : (
          <p className="whitespace-pre-wrap">{text.body}</p>
        )}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-fg-light">
        <span>{timeAgo(text.sentAt ?? text.createdAt)}</span>
        {outbound && text.status !== "draft" ? <span>· {text.status}</span> : null}
        {isDraft ? <Badge variant="warning">Draft, not sent</Badge> : null}
      </div>
      {text.error ? <p className="mt-0.5 max-w-[85%] text-xs text-tag-red">{text.error}</p> : null}
      {isDraft && !editing ? (
        <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
          <Button size="sm" variant="ghost" onClick={() => run("discard")} disabled={!!busy}>
            {busy === "discard" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Delete className="size-4" />}
            Discard
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)} disabled={!!busy}>
            <Edit className="size-4" /> Edit
          </Button>
          <Button size="sm" onClick={() => run("send")} disabled={!!busy || !!sendBlocked} title={sendBlocked ?? undefined}>
            {busy === "send" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Send className="size-4" />}
            Approve and send
          </Button>
        </div>
      ) : null}
      {isDraft && !editing && sendBlocked ? <p className="mt-1 max-w-[85%] text-right text-xs text-fg-tertiary">Sending opens when the gate above clears.</p> : null}
      {error ? <p role="alert" className="mt-1 max-w-[85%] text-xs text-tag-red">{error}</p> : null}
    </li>
  );
}
