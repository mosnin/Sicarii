"use client";

// Settings > Offer and product: train productContext from the website, pick
// or write the offer every first email asks for, preview a sample email, and
// manage custom playbooks next to the built-in library.

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Add, BookOpen, Delete, Globe, SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog, LoadError, Loading, Note, Row, Section, api, ago, useLoad } from "./kit";

type Goal = "book_call" | "start_trial" | "get_reply";
type Offer = { goal: Goal; text: string; bookingMethod?: "link" | "propose_times" | null; bookingUrl?: string | null };
type Suggestion = { goal: Goal; text: string; why: string };
type Summary = {
  whatWeSell: string;
  whoBuys: string;
  problemsSolved: string[];
  proofPoints: string[];
  pricing: string | null;
  competitors: string[];
  differentiators: string[];
};

const GOALS: { value: Goal; label: string }[] = [
  { value: "get_reply", label: "Get a reply" },
  { value: "book_call", label: "Book a call" },
  { value: "start_trial", label: "Start a trial" },
];
const goalLabel = (g: Goal) => GOALS.find((x) => x.value === g)?.label ?? g;

export function OfferSection({
  productContext,
  trainedFromUrl,
  trainedAt,
}: {
  productContext: string;
  trainedFromUrl: string | null;
  trainedAt: string | null;
}) {
  return (
    <div className="space-y-8">
      <p className="text-sm text-fg-secondary">
        Website notes guide targeting. <Link className="text-primary underline" href="/knowledge">Review the brief and approve claims in Knowledge</Link>.
      </p>
      <TrainFromWebsite productContext={productContext} trainedFromUrl={trainedFromUrl} trainedAt={trainedAt} />
      <OfferEditor />
      <Playbooks />
    </div>
  );
}

/* --------------------------- Train from website -------------------------- */

function TrainFromWebsite({ productContext, trainedFromUrl, trainedAt }: { productContext: string; trainedFromUrl: string | null; trainedAt: string | null }) {
  const router = useRouter();
  const [url, setUrl] = useState(trainedFromUrl ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [pages, setPages] = useState<number | null>(null);

  async function train() {
    if (!url.trim() || busy) return;
    setBusy(true);
    setErr(null);
    const r = await api<{ summary: Summary; pages: { url: string }[] }>("/api/outreach/train", { method: "POST", json: { url: url.trim() } });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setSummary(r.data.summary);
    setPages(r.data.pages.length);
    router.refresh();
  }

  return (
    <Section
      title="Your product"
      description="Scalar reads your website and writes down what you sell, who buys it and your proof. Every email is grounded in it. Uses credits."
    >
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && train()} placeholder="yourcompany.com" aria-label="Your website" />
        <Button variant="outline" onClick={train} disabled={!url.trim() || busy} aria-busy={busy}>
          {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Globe className="size-4" />}
          {busy ? "Reading your site" : "Train from website"}
        </Button>
      </div>
      <div className="mt-2 space-y-1">
        <Note tone="error">{err}</Note>
        {trainedAt && !summary && <Note tone="muted">Last trained from {trainedFromUrl} ({ago(trainedAt)}).</Note>}
      </div>

      {summary ? (
        <div className="mt-3 space-y-3 rounded-2xl border border-border bg-surface p-3 text-sm">
          <p className="text-xs text-fg-tertiary">Read {pages} pages. This is now your product context.</p>
          <SummaryBlock label="What you sell" text={summary.whatWeSell} />
          <SummaryBlock label="Who buys it" text={summary.whoBuys} />
          <SummaryList label="Problems solved" items={summary.problemsSolved} />
          <SummaryList label="Proof" items={summary.proofPoints} />
          <SummaryBlock label="Pricing" text={summary.pricing ?? "Not stated on the site"} />
          <SummaryList label="Competitors named" items={summary.competitors} />
          <SummaryList label="What sets you apart" items={summary.differentiators} />
        </div>
      ) : productContext ? (
        <details className="mt-3 rounded-2xl border border-border bg-surface p-3">
          <summary className="cursor-pointer text-sm text-fg-secondary">Current product context</summary>
          <p className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-sm text-foreground">{productContext}</p>
        </details>
      ) : (
        <p className="mt-3 text-sm text-fg-tertiary">No product context yet. Train from your website, or write it on the Product page.</p>
      )}
    </Section>
  );
}

function SummaryBlock({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <p className="twenty-label">{label}</p>
      <p className="mt-0.5 text-foreground">{text}</p>
    </div>
  );
}

function SummaryList({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <p className="twenty-label">{label}</p>
      <div className="mt-1 flex flex-wrap gap-1">
        {items.map((i) => (
          <Badge key={i} variant="outline">
            <span className="max-w-72 truncate" title={i}>
              {i}
            </span>
          </Badge>
        ))}
      </div>
    </div>
  );
}

/* --------------------------------- Offer -------------------------------- */

function OfferEditor() {
  const saved = useLoad<{ offer: Offer | null }>("/api/outreach/offer");
  if (saved.loading && !saved.data) return <Section title="Your offer" flush><Loading label="Loading your offer" /></Section>;
  if (saved.error && !saved.data) return <Section title="Your offer" flush><LoadError message={saved.error} onRetry={saved.reload} /></Section>;
  return <OfferForm initial={saved.data?.offer ?? null} onSaved={saved.reload} />;
}

function OfferForm({ initial, onSaved }: { initial: Offer | null; onSaved: () => void }) {
  const [goal, setGoal] = useState<Goal>(initial?.goal ?? "get_reply");
  const [text, setText] = useState(initial?.text ?? "");
  const [method, setMethod] = useState<"link" | "propose_times">(initial?.bookingMethod ?? "propose_times");
  const [bookingUrl, setBookingUrl] = useState(initial?.bookingUrl ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [preview, setPreview] = useState<{ subject: string; body: string; tip: string | null; whyPicked: string; violations: string[] } | null>(null);
  const [contactQuery, setContactQuery] = useState("");
  const [contacts, setContacts] = useState<{ id: string; name: string | null; email: string | null; company: string | null }[]>([]);
  const [contactId, setContactId] = useState<string | null>(null);

  const offer = (): Offer => ({
    goal,
    text: text.trim(),
    bookingMethod: goal === "book_call" ? method : null,
    bookingUrl: goal === "book_call" && method === "link" ? bookingUrl.trim() || null : null,
  });

  async function suggest() {
    setBusy("suggest");
    setMsg(null);
    const r = await api<{ offers: Suggestion[] }>("/api/outreach/offer/suggest", { method: "POST" });
    setBusy(null);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    setSuggestions(r.data.offers);
  }

  async function save() {
    if (!text.trim()) return setMsg({ tone: "error", text: "Write the offer in one sentence first." });
    setBusy("save");
    setMsg(null);
    const r = await api("/api/outreach/offer", { method: "POST", json: offer() });
    setBusy(null);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    setMsg({ tone: "ok", text: "Saved. New first emails ask for this." });
    onSaved();
  }

  async function runPreview() {
    setBusy("preview");
    setMsg(null);
    const r = await api<{ preview: NonNullable<typeof preview> }>("/api/outreach/offer/preview", {
      method: "POST",
      json: { offer: text.trim() ? offer() : undefined, contactId: contactId ?? undefined },
    });
    setBusy(null);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    setPreview(r.data.preview);
  }

  async function findContacts(q: string) {
    setContactQuery(q);
    setContactId(null);
    if (q.trim().length < 2) return setContacts([]);
    const r = await api<{ contacts: typeof contacts }>(`/api/contacts?q=${encodeURIComponent(q.trim())}`);
    if (r.ok) setContacts(r.data.contacts.slice(0, 6));
  }

  return (
    <Section
      title="Your offer"
      description="The one small thing every first email asks for. Make it valuable even if they never buy."
      flush
      action={
        <Button variant="outline" size="sm" onClick={suggest} disabled={!!busy} aria-busy={busy === "suggest"}>
          {busy === "suggest" && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          Suggest offers
        </Button>
      }
    >
      {suggestions && (
        <div className="grid gap-2 border-b border-border p-3 sm:grid-cols-2">
          {suggestions.map((s) => (
            <div key={s.text} className="flex flex-col rounded-2xl border border-border bg-background p-3">
              <Badge variant="secondary" className="self-start">{goalLabel(s.goal)}</Badge>
              <p className="mt-1.5 text-sm text-foreground">{s.text}</p>
              <p className="mt-1 flex-1 text-xs text-fg-tertiary">{s.why}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-2 self-start"
                onClick={() => {
                  setGoal(s.goal);
                  setText(s.text);
                  setSuggestions(null);
                }}
              >
                Use this offer
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="divide-y divide-border">
        <Row label="Goal">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Goal">
            {GOALS.map((g) => (
              <Button
                key={g.value}
                size="sm"
                variant={goal === g.value ? "secondary" : "outline"}
                role="radio"
                aria-checked={goal === g.value}
                onClick={() => setGoal(g.value)}
              >
                {g.label}
              </Button>
            ))}
          </div>
        </Row>
        <Row label="Offer" hint="One sentence">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={600} placeholder="A free 15 minute review of your outbound copy, with three fixes." />
        </Row>
        {goal === "book_call" && (
          <Row label="Booking">
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Booking method">
                {(
                  [
                    ["propose_times", "Propose times in the reply"],
                    ["link", "Send a booking link"],
                  ] as const
                ).map(([v, label]) => (
                  <Button
                    key={v}
                    size="sm"
                    variant={method === v ? "secondary" : "outline"}
                    role="radio"
                    aria-checked={method === v}
                    onClick={() => setMethod(v)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              {method === "link" && (
                <Input type="url" value={bookingUrl} onChange={(e) => setBookingUrl(e.target.value)} placeholder="https://cal.com/you/15min" aria-label="Booking URL" />
              )}
            </div>
          </Row>
        )}
        <Row label="Preview for" hint="Optional. Otherwise a recent contact.">
          <div className="relative">
            <Input value={contactQuery} onChange={(e) => findContacts(e.target.value)} placeholder="Search a contact" aria-label="Preview for contact" />
            {contacts.length > 0 && !contactId && (
              <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-2xl border border-border bg-popover p-1 shadow-lg">
                {contacts.map((c) => (
                  <li key={c.id}>
                    <Button
                      variant="ghost"
                      className="w-full justify-start"
                      onClick={() => {
                        setContactId(c.id);
                        setContactQuery(c.name || c.email || "Contact");
                        setContacts([]);
                      }}
                    >
                      <span className="truncate text-foreground">{c.name || c.email}</span>
                      {c.company && <span className="truncate text-fg-tertiary">{c.company}</span>}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Row>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-3 py-2.5">
        {msg && (
          <span className="mr-auto">
            <Note tone={msg.tone}>{msg.text}</Note>
          </span>
        )}
        <Button variant="outline" size="sm" onClick={runPreview} disabled={!!busy} aria-busy={busy === "preview"}>
          {busy === "preview" && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          Preview email
        </Button>
        <Button size="sm" onClick={save} disabled={!!busy} aria-busy={busy === "save"}>
          {busy === "save" && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          Save offer
        </Button>
      </div>
      {preview && (
        <div className="space-y-2 border-t border-border p-3">
          <p className="twenty-label">Sample first email (not saved, not sent)</p>
          {preview.violations.length > 0 ? (
            <Note tone="error">Scalar could not write a clean draft: {preview.violations.join("; ")}</Note>
          ) : (
            <div className="rounded-2xl border border-border bg-surface p-3 text-sm">
              <p className="font-medium text-foreground">{preview.subject}</p>
              <p className="mt-2 whitespace-pre-wrap text-foreground">{preview.body}</p>
              {preview.whyPicked && <p className="mt-3 text-xs text-fg-tertiary">Why this angle: {preview.whyPicked}</p>}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

/* ------------------------------- Playbooks ------------------------------ */

type PlaybookItem = { id: string; title: string; summary: string; useFor: string[]; custom: boolean };

function Playbooks() {
  const list = useLoad<{ playbooks: PlaybookItem[] }>("/api/outreach/playbooks");
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [removing, setRemoving] = useState<PlaybookItem | null>(null);
  const items = list.data?.playbooks ?? [];
  const custom = items.filter((p) => p.custom);
  const builtIn = items.filter((p) => !p.custom);

  async function add() {
    if (!title.trim() || !body.trim()) return;
    setBusy(true);
    setErr(null);
    const r = await api("/api/outreach/playbooks", { method: "POST", json: { title: title.trim(), summary: summary.trim(), body: body.trim() } });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setTitle("");
    setSummary("");
    setBody("");
    setAdding(false);
    list.reload();
  }

  return (
    <Section
      title="Playbooks"
      description="How Scalar writes. It picks up to three per email: yours first, then the built-in library."
      flush
      action={
        <Button variant="outline" size="sm" onClick={() => setAdding((a) => !a)} aria-expanded={adding}>
          <Add className="size-4" />
          Add playbook
        </Button>
      }
    >
      {adding && (
        <div className="space-y-2 border-b border-border p-3">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" maxLength={120} aria-label="Playbook title" />
          <Input value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="One line on when to use it (optional)" maxLength={400} aria-label="Playbook summary" />
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={6} maxLength={20000} placeholder="The playbook in your words: the angle, what to say, what never to say." aria-label="Playbook body" />
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto">
              <Note tone="error">{err}</Note>
            </span>
            <Button variant="ghost" size="sm" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={add} disabled={!title.trim() || !body.trim() || busy} aria-busy={busy}>
              Save playbook
            </Button>
          </div>
        </div>
      )}
      {list.loading && !list.data ? (
        <Loading label="Loading playbooks" />
      ) : list.error && !list.data ? (
        <LoadError message={list.error} onRetry={list.reload} />
      ) : items.length === 0 ? (
        <EmptyState icon={BookOpen} title="No playbooks" description="Add one in your own words and Scalar will write by it." />
      ) : (
        <div>
          <p className="twenty-label px-3 pb-1 pt-3">Yours</p>
          {custom.length === 0 ? (
            <p className="px-3 pb-3 text-sm text-fg-tertiary">None yet. Add one to teach Scalar your own angle.</p>
          ) : (
            <ul className="divide-y divide-border border-b border-border">
              {custom.map((p) => (
                <PlaybookRow key={p.id} p={p} onDelete={() => setRemoving(p)} />
              ))}
            </ul>
          )}
          <p className="twenty-label px-3 pb-1 pt-3">Built in</p>
          <ul className="divide-y divide-border">
            {builtIn.map((p) => (
              <PlaybookRow key={p.id} p={p} />
            ))}
          </ul>
        </div>
      )}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Delete "${removing?.title ?? ""}"?`}
        description="Scalar stops writing by it. Emails already written keep their text."
        confirmLabel="Delete playbook"
        destructive
        onConfirm={async () => {
          if (!removing) return;
          const r = await api(`/api/outreach/playbooks/${removing.id}`, { method: "DELETE" });
          if (!r.ok) return r.error;
          list.reload();
        }}
      />
    </Section>
  );
}

function PlaybookRow({ p, onDelete }: { p: PlaybookItem; onDelete?: () => void }) {
  return (
    <li className="flex items-start gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">{p.title}</p>
        {p.summary && <p className="line-clamp-2 text-xs text-fg-tertiary">{p.summary}</p>}
      </div>
      {p.useFor.length > 0 && (
        <div className="hidden shrink-0 flex-wrap justify-end gap-1 sm:flex">
          {p.useFor.slice(0, 3).map((u) => (
            <Badge key={u} variant="outline">
              {u.replace(/_/g, " ")}
            </Badge>
          ))}
        </div>
      )}
      {onDelete && (
        <Button variant="ghost" size="icon-xs" onClick={onDelete} aria-label={`Delete ${p.title}`}>
          <Delete className="size-4" />
        </Button>
      )}
    </li>
  );
}
