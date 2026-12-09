"use client";

/**
 * Inbound > Social. Post drafts written against a playbook, sized to each
 * platform's limit. Nothing is posted by Scalar and no social login is
 * stored: a person posts by hand and marks the draft posted, with the link.
 */

import { useMemo, useState, type FormEvent } from "react";
import { ArrowUpRight, Checkmark, Copy, Delete, Edit, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { api, ErrorLine, Field, FilterChips, Panel, selectClass, timeAgo } from "./inbound-shared";

export type SocialDraftItem = {
  id: string;
  platform: string;
  playbook: string | null;
  body: string;
  status: string;
  postedAt: string | null;
  postedUrl: string | null;
  createdAt: string;
};
export type Playbook = { id: string; name: string; when: string; how: string[]; avoid: string[] };

const PLATFORM_LABEL: Record<string, string> = { x: "X", linkedin: "LinkedIn", instagram: "Instagram", facebook: "Facebook" };
const len = (s: string) => [...s.trim()].length;

export function InboundSocial({
  initialDrafts,
  playbooks,
  limits,
}: {
  initialDrafts: SocialDraftItem[];
  playbooks: Playbook[];
  limits: Record<string, number>;
}) {
  const platforms = Object.keys(limits);
  const [drafts, setDrafts] = useState(initialDrafts);
  const [playbookId, setPlaybookId] = useState(playbooks[0]?.id ?? "");
  const [platform, setPlatform] = useState(platforms.includes("linkedin") ? "linkedin" : platforms[0]);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("draft");

  const playbook = playbooks.find((p) => p.id === playbookId) ?? null;
  const limit = limits[platform] ?? 0;
  const count = len(body);
  const over = count > limit;

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: drafts.length };
    for (const d of drafts) c[d.status] = (c[d.status] ?? 0) + 1;
    return c;
  }, [drafts]);
  const shown = filter === "all" ? drafts : drafts.filter((d) => d.status === filter);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const d = await api<{ draft: SocialDraftItem }>("/api/social-drafts", {
        method: "POST",
        json: { platform, body, ...(playbookId ? { playbook: playbookId } : {}) },
      });
      setDrafts((prev) => [d.draft, ...prev]);
      setBody("");
      setFilter("draft");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-fg-tertiary">Scalar never posts for you and keeps no social logins. Post by hand, then mark it posted here.</p>

      <Panel title="Write a post">
        <form onSubmit={save} className="grid gap-4 p-3 lg:grid-cols-[1fr_minmax(240px,320px)]">
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <Field label="Playbook">
                <select value={playbookId} onChange={(e) => setPlaybookId(e.target.value)} className={selectClass}>
                  {playbooks.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  <option value="">No playbook</option>
                </select>
              </Field>
              <Field label="Platform">
                <select value={platform} onChange={(e) => setPlatform(e.target.value)} className={selectClass}>
                  {platforms.map((p) => (
                    <option key={p} value={p}>
                      {PLATFORM_LABEL[p] ?? p} ({limits[p].toLocaleString()})
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={7} placeholder="Write the post, or ask Scalar to draft one with this playbook." aria-label="Post text" aria-describedby="social-count" />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span id="social-count" aria-live="polite" className={cn("text-xs tabular-nums", over ? "font-medium text-tag-red" : "text-fg-tertiary")}>
                {count.toLocaleString()} / {limit.toLocaleString()}
                {over ? ` (${(count - limit).toLocaleString()} over for ${PLATFORM_LABEL[platform] ?? platform})` : ""}
              </span>
              <Button size="sm" type="submit" disabled={busy || count === 0 || over}>
                {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
                Save draft
              </Button>
            </div>
            <ErrorLine message={error} />
          </div>
          {playbook ? (
            <aside className="space-y-2 rounded-[8px] border border-border bg-surface p-3 text-sm">
              <p className="font-medium text-foreground">{playbook.name}</p>
              <p className="text-fg-secondary">{playbook.when}</p>
              <ol className="list-decimal space-y-0.5 pl-4 text-fg-secondary">
                {playbook.how.map((h) => (
                  <li key={h}>{h}</li>
                ))}
              </ol>
              <p className="twenty-label pt-1">Avoid</p>
              <ul className="space-y-0.5 text-fg-tertiary">
                {playbook.avoid.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </aside>
          ) : null}
        </form>
      </Panel>

      <Panel title="Drafts">
        <div className="border-b border-border px-3 py-2">
          <FilterChips
            label="Draft status"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "draft", label: "Waiting", count: counts.draft ?? 0 },
              { value: "posted", label: "Posted", count: counts.posted ?? 0 },
              { value: "discarded", label: "Discarded", count: counts.discarded ?? 0 },
              { value: "all", label: "All", count: counts.all },
            ]}
          />
        </div>
        {shown.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-fg-tertiary">
            {drafts.length === 0 ? "No drafts yet. Write one above, or ask Scalar for a week of posts." : "Nothing here."}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {shown.map((d) => (
              <DraftRow
                key={d.id}
                draft={d}
                limit={limits[d.platform] ?? 0}
                playbookName={playbooks.find((p) => p.id === d.playbook)?.name ?? null}
                onChange={(next) => setDrafts((prev) => prev.map((p) => (p.id === next.id ? next : p)))}
              />
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function DraftRow({
  draft,
  limit,
  playbookName,
  onChange,
}: {
  draft: SocialDraftItem;
  limit: number;
  playbookName: string | null;
  onChange: (d: SocialDraftItem) => void;
}) {
  const [mode, setMode] = useState<"edit" | "posted" | null>(null);
  const [body, setBody] = useState(draft.body);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = draft.status === "draft";

  async function patch(json: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const d = await api<{ draft: SocialDraftItem }>(`/api/social-drafts/${draft.id}`, { method: "PATCH", json });
      onChange(d.draft);
      setMode(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft.body);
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
        <Badge variant="outline">{PLATFORM_LABEL[draft.platform] ?? draft.platform}</Badge>
        {draft.status === "posted" ? <Badge variant="success">Posted</Badge> : draft.status === "discarded" ? <Badge variant="secondary">Discarded</Badge> : <Badge variant="warning">Waiting</Badge>}
        <span className="text-xs text-fg-tertiary">
          {playbookName ? `${playbookName} · ` : ""}
          {len(draft.body).toLocaleString()} / {limit.toLocaleString()} · {timeAgo(draft.postedAt ?? draft.createdAt)}
        </span>
        {draft.postedUrl ? (
          <a href={draft.postedUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-xs text-primary hover:underline">
            View post <ArrowUpRight className="size-3" animate="none" />
          </a>
        ) : null}
      </div>
      {mode === "edit" ? (
        <div className="mt-2 space-y-2">
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} aria-label="Edit post" />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={cn("text-xs tabular-nums", len(body) > limit ? "font-medium text-tag-red" : "text-fg-tertiary")}>
              {len(body).toLocaleString()} / {limit.toLocaleString()}
            </span>
            <div className="flex gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => { setBody(draft.body); setMode(null); }} disabled={busy}>
                Cancel
              </Button>
              <Button size="sm" variant="outline" onClick={() => patch({ action: "edit", body })} disabled={busy || len(body) === 0 || len(body) > limit}>
                Save
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <p className={cn("mt-1.5 whitespace-pre-wrap text-sm", draft.status === "discarded" ? "text-fg-tertiary" : "text-foreground")}>{draft.body}</p>
      )}

      {mode === "posted" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void patch({ action: "posted", ...(url.trim() ? { url: url.trim() } : {}) });
          }}
          className="mt-2 flex flex-wrap items-end gap-2"
        >
          <Field label="Link to the post (optional)">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" className="w-72 max-w-full" autoFocus />
          </Field>
          <Button size="sm" type="submit" disabled={busy}>
            {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Checkmark className="size-4" />}
            Mark posted
          </Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setMode(null)} disabled={busy}>
            Cancel
          </Button>
        </form>
      ) : waiting && mode === null ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="sm" variant="ghost" onClick={copy}>
            {copied ? <Checkmark className="size-4" animate="mount" /> : <Copy className="size-4" />}
            {copied ? "Copied" : "Copy"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setMode("edit")} disabled={busy}>
            <Edit className="size-4" /> Edit
          </Button>
          <Button size="sm" variant="ghost" onClick={() => patch({ action: "discard" })} disabled={busy}>
            <Delete className="size-4" /> Discard
          </Button>
          <Button size="sm" variant="outline" onClick={() => setMode("posted")} disabled={busy}>
            <Checkmark className="size-4" /> Mark posted
          </Button>
        </div>
      ) : null}
      {error ? <div className="mt-1.5"><ErrorLine message={error} /></div> : null}
    </li>
  );
}
