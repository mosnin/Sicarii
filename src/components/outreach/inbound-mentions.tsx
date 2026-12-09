"use client";

/**
 * Inbound > Mentions. Watched terms (brand, competitor, topic; at most 25)
 * that Scalar searches every six hours on public sources, and what it found.
 * A person turns a mention into a lead, asks for a reply draft to copy and
 * post by hand (Scalar never posts), notes it, or skips it.
 */

import { useMemo, useState, type FormEvent } from "react";
import { Add, ArrowUpRight, Checkmark, Copy, Delete, Pause, Radar, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { api, ErrorLine, Field, FilterChips, Panel, selectClass, timeAgo } from "./inbound-shared";

export type WatchItem = { id: string; term: string; kind: string; active: boolean; lastCheckedAt: string | null; createdAt: string };
export type MentionItem = {
  id: string;
  watchId: string;
  source: string;
  url: string;
  title: string | null;
  snippet: string | null;
  author: string | null;
  publishedAt: string | null;
  status: string;
  replyDraft: string | null;
  createdAt: string;
  watch: { term: string; kind: string };
};

const SOURCE_LABEL: Record<string, string> = { hackernews: "Hacker News", gdelt: "News", reddit: "Reddit", youtube: "YouTube", web: "Web" };
const STATUS_LABEL: Record<string, { label: string; variant: "primary" | "success" | "secondary" | "outline" }> = {
  new: { label: "New", variant: "primary" },
  lead: { label: "Lead", variant: "success" },
  replied: { label: "Reply drafted", variant: "outline" },
  noted: { label: "Noted", variant: "secondary" },
  skipped: { label: "Skipped", variant: "secondary" },
};

export function InboundMentions({
  initialWatches,
  maxWatches,
  initialMentions,
  sources,
}: {
  initialWatches: WatchItem[];
  maxWatches: number;
  initialMentions: MentionItem[];
  sources: string[];
}) {
  const [watches, setWatches] = useState(initialWatches);
  const [mentions, setMentions] = useState(initialMentions);
  const [status, setStatus] = useState("new");
  const [source, setSource] = useState("all");

  async function reloadMentions() {
    try {
      const d = await api<{ mentions: MentionItem[] }>("/api/mentions?limit=200");
      setMentions(d.mentions);
    } catch {
      /* the next action will surface the error */
    }
  }

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: mentions.length };
    for (const m of mentions) c[m.status] = (c[m.status] ?? 0) + 1;
    return c;
  }, [mentions]);
  const shown = mentions.filter((m) => (status === "all" || m.status === status) && (source === "all" || m.source === source));

  return (
    <div className="space-y-4">
      <Watches
        watches={watches}
        max={maxWatches}
        onWatches={setWatches}
        onChecked={reloadMentions}
        onRemoved={(id) => setMentions((prev) => prev.filter((m) => m.watchId !== id))}
      />

      <Panel
        title="Found mentions"
        meta={
          <select value={source} onChange={(e) => setSource(e.target.value)} className={selectClass} aria-label="Source">
            <option value="all">All sources</option>
            {[...new Set([...sources, ...mentions.map((m) => m.source)])].map((s) => (
              <option key={s} value={s}>
                {SOURCE_LABEL[s] ?? s}
              </option>
            ))}
          </select>
        }
      >
        <div className="border-b border-border px-3 py-2">
          <FilterChips
            label="Mention status"
            value={status}
            onChange={setStatus}
            options={[
              { value: "new", label: "New", count: counts.new ?? 0 },
              { value: "lead", label: "Leads", count: counts.lead ?? 0 },
              { value: "replied", label: "Reply drafted", count: counts.replied ?? 0 },
              { value: "noted", label: "Noted", count: counts.noted ?? 0 },
              { value: "skipped", label: "Skipped", count: counts.skipped ?? 0 },
              { value: "all", label: "All", count: counts.all },
            ]}
          />
        </div>
        {mentions.length === 0 ? (
          <EmptyState
            icon={Radar}
            title="Nothing found yet"
            description={
              watches.length === 0
                ? "Add your brand, a competitor or a topic above. Scalar checks public sources every six hours."
                : "Scalar checks every six hours. Use Check now on a watch to look right away."
            }
          />
        ) : shown.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-fg-tertiary">No mentions match these filters.</p>
        ) : (
          <ul className="divide-y divide-border">
            {shown.map((m) => (
              <MentionRow key={m.id} mention={m} onChange={(next) => setMentions((prev) => prev.map((p) => (p.id === next.id ? { ...p, ...next } : p)))} />
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function Watches({
  watches,
  max,
  onWatches,
  onChecked,
  onRemoved,
}: {
  watches: WatchItem[];
  max: number;
  onWatches: (w: WatchItem[]) => void;
  onChecked: () => Promise<void>;
  onRemoved: (id: string) => void;
}) {
  const [term, setTerm] = useState("");
  const [kind, setKind] = useState("brand");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const full = watches.length >= max;

  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy("add");
    setError(null);
    try {
      const d = await api<{ watch: WatchItem }>("/api/mentions/watches", { method: "POST", json: { term, kind } });
      onWatches(watches.some((w) => w.id === d.watch.id) ? watches : [...watches, d.watch]);
      setTerm("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function act(w: WatchItem, action: "pause" | "check" | "remove") {
    setBusy(`${action}:${w.id}`);
    setError(null);
    setNotice(null);
    try {
      if (action === "pause") {
        const d = await api<{ watch: WatchItem }>(`/api/mentions/watches/${w.id}`, { method: "PATCH", json: { active: !w.active } });
        onWatches(watches.map((x) => (x.id === w.id ? d.watch : x)));
      } else if (action === "check") {
        const d = await api<{ added: number; failedSources: string[] }>(`/api/mentions/watches/${w.id}`, { method: "POST" });
        onWatches(watches.map((x) => (x.id === w.id ? { ...x, lastCheckedAt: new Date().toISOString() } : x)));
        setNotice(
          `"${w.term}": ${d.added === 0 ? "nothing new" : `${d.added} new`}${d.failedSources.length ? `. Could not reach ${d.failedSources.length} source${d.failedSources.length === 1 ? "" : "s"}.` : "."}`,
        );
        await onChecked();
      } else {
        await api(`/api/mentions/watches/${w.id}`, { method: "DELETE" });
        onWatches(watches.filter((x) => x.id !== w.id));
        onRemoved(w.id);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel title="Watches" meta={<span className="text-xs tabular-nums text-fg-tertiary">{watches.length} of {max}</span>}>
      <form onSubmit={add} className="flex flex-wrap items-end gap-2 border-b border-border px-3 py-2">
        <Field label="Term">
          <Input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Your brand, a rival, a topic" maxLength={80} className="w-64 max-w-full" disabled={full} />
        </Field>
        <Field label="Kind">
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={selectClass} disabled={full}>
            <option value="brand">Brand</option>
            <option value="competitor">Competitor</option>
            <option value="topic">Topic</option>
          </select>
        </Field>
        <Button size="sm" type="submit" variant="outline" disabled={full || busy === "add" || term.trim().length < 2}>
          {busy === "add" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Add className="size-4" />}
          Watch
        </Button>
        {full ? <span className="text-xs text-fg-tertiary">That is the limit of {max}. Remove one to add another.</span> : null}
      </form>
      {(error || notice) && (
        <div className="border-b border-border px-3 py-2">
          <ErrorLine message={error} />
          {notice ? <p className="text-sm text-fg-secondary">{notice}</p> : null}
        </div>
      )}
      {watches.length === 0 ? (
        <p className="px-3 py-4 text-sm text-fg-tertiary">Not watching anything yet. Start with your own brand name.</p>
      ) : (
        <ul className="divide-y divide-border">
          {watches.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-sm font-medium text-foreground">{w.term}</span>
                <Badge variant="outline">{w.kind.charAt(0).toUpperCase() + w.kind.slice(1)}</Badge>
                {!w.active ? <Badge variant="secondary">Paused</Badge> : null}
                <span className="truncate text-xs text-fg-light">{w.lastCheckedAt ? `checked ${timeAgo(w.lastCheckedAt)}` : "not checked yet"}</span>
              </div>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => act(w, "check")} disabled={!!busy}>
                  {busy === `check:${w.id}` ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Radar className="size-4" />}
                  Check now
                </Button>
                <Button size="sm" variant="ghost" onClick={() => act(w, "pause")} disabled={!!busy}>
                  <Pause className="size-4" />
                  {w.active ? "Pause" : "Resume"}
                </Button>
                <Button size="icon-sm" variant="ghost" onClick={() => act(w, "remove")} disabled={!!busy} aria-label={`Stop watching ${w.term}`} title="Remove (its mentions go too)">
                  <Delete className="size-4" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function MentionRow({ mention: m, onChange }: { mention: MentionItem; onChange: (m: Partial<MentionItem> & { id: string }) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [leadOpen, setLeadOpen] = useState(false);
  const badge = STATUS_LABEL[m.status] ?? { label: m.status, variant: "secondary" as const };

  async function act(action: "reply" | "note" | "skip") {
    setBusy(action);
    setError(null);
    try {
      const d = await api<{ mention: MentionItem }>(`/api/mentions/${m.id}`, { method: "POST", json: { action } });
      onChange(d.mention);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function copy() {
    if (!m.replyDraft) return;
    try {
      await navigator.clipboard.writeText(m.replyDraft);
      playIconSound(Copy);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("Could not copy. Select the text and copy it by hand.");
    }
  }

  return (
    <li className="px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline">{SOURCE_LABEL[m.source] ?? m.source}</Badge>
        <Badge variant={badge.variant}>{badge.label}</Badge>
        <span className="text-xs text-fg-tertiary">
          {m.watch.term} · {m.author ? `${m.author} · ` : ""}
          {timeAgo(m.publishedAt ?? m.createdAt)}
        </span>
      </div>
      <a href={m.url} target="_blank" rel="noopener noreferrer nofollow" className="mt-1 inline-flex items-center gap-1 text-sm font-medium text-foreground hover:underline">
        <span className="line-clamp-1">{m.title || m.url}</span>
        <ArrowUpRight className="size-3.5 shrink-0 text-fg-tertiary" animate="none" />
      </a>
      {m.snippet ? <p className="mt-0.5 line-clamp-2 text-sm text-fg-secondary">{m.snippet}</p> : null}

      {m.replyDraft ? (
        <div className="mt-2 rounded-2xl border border-border bg-surface p-2.5">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="twenty-label">Reply draft, to post yourself</span>
            <Button size="sm" variant="ghost" onClick={copy}>
              {copied ? <Checkmark className="size-4" animate="mount" /> : <Copy className="size-4" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <p className="whitespace-pre-wrap text-sm text-foreground">{m.replyDraft}</p>
        </div>
      ) : null}

      {m.status !== "lead" && m.status !== "skipped" ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" onClick={() => setLeadOpen(true)} disabled={!!busy}>
            To lead
          </Button>
          <Button size="sm" variant="ghost" onClick={() => act("reply")} disabled={!!busy} title="Costs credits. Scalar never posts it.">
            {busy === "reply" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
            {m.replyDraft ? "Redraft reply" : "Draft reply"}
          </Button>
          {m.status !== "noted" ? (
            <Button size="sm" variant="ghost" onClick={() => act("note")} disabled={!!busy}>
              Note
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => act("skip")} disabled={!!busy}>
            Skip
          </Button>
        </div>
      ) : null}
      {error ? <div className="mt-1.5"><ErrorLine message={error} /></div> : null}
      <ToLeadDialog mention={m} open={leadOpen} onOpenChange={setLeadOpen} onDone={() => onChange({ id: m.id, status: "lead" })} />
    </li>
  );
}

function ToLeadDialog({
  mention,
  open,
  onOpenChange,
  onDone,
}: {
  mention: MentionItem;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone: () => void;
}) {
  const [as, setAs] = useState<"contact" | "entity">("contact");
  const [name, setName] = useState("");
  const [company, setCompany] = useState("");
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const json =
        as === "entity"
          ? { action: "to_lead", as, company, ...(domain.trim() ? { domain } : {}) }
          : { action: "to_lead", as, ...(name.trim() ? { name } : {}), ...(company.trim() ? { company } : {}) };
      await api(`/api/mentions/${mention.id}`, { method: "POST", json });
      onDone();
      onOpenChange(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(d) => onOpenChange(d.open)}>
      <DialogContent size="sm">
        <form onSubmit={submit} className="flex min-h-0 flex-col">
          <DialogHeader
            title="Save as a lead"
            description="Only fill in what you know from reading the post. Left blank, Scalar saves the poster's public handle and nothing guessed."
          />
          <DialogBody className="space-y-3">
            <Field label="Save as">
              <select value={as} onChange={(e) => setAs(e.target.value as "contact" | "entity")} className={cn(selectClass, "w-full")}>
                <option value="contact">A person</option>
                <option value="entity">A company</option>
              </select>
            </Field>
            {as === "contact" ? (
              <Field label="Name" hint={mention.author ? `Blank uses the handle "${mention.author}".` : "This post has no author, so a name is needed."}>
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
              </Field>
            ) : null}
            <Field label={as === "entity" ? "Company name (required)" : "Company"}>
              <Input value={company} onChange={(e) => setCompany(e.target.value)} maxLength={200} />
            </Field>
            {as === "entity" ? (
              <Field label="Domain">
                <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" maxLength={200} />
              </Field>
            ) : null}
            <ErrorLine message={error} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || (as === "entity" && !company.trim()) || (as === "contact" && !mention.author && !name.trim())}>
              {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
              Save lead
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
