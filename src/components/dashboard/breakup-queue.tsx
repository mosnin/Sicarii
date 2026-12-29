"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

/**
 * BreakupQueue - the review surface for stalled-deal breakup drafts. Scalar
 * notices a cold deal, writes a grounded "breakup" email, and holds it here
 * for one-click human approval; it is never auto-sent (see
 * docs/decisions/0012-breakup-drafts.md). A Twenty-style panel: a header row
 * and hairline-divided draft rows with inline actions.
 *
 * Server component reads the initial queue via the ops layer (see
 * src/app/(dashboard)/dashboard/page.tsx); this client component owns the
 * approve/edit/dismiss interactions and removes a draft from view the moment
 * it's decided (optimistic - the REST call is the source of truth).
 */

import { useState } from "react";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { Checkmark, Dismiss, Edit, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";

export type PendingDraftItem = {
  id: string;
  subject: string;
  body: string;
  createdAt: string;
  contact: { id: string; name: string | null; email: string | null; company: string | null; status: string };
};

const EASE = [0.16, 1, 0.3, 1] as const;

function contactLabel(contact: PendingDraftItem["contact"]): string {
  const who = contact.name || contact.email || "Unnamed contact";
  return contact.company ? `${who} · ${contact.company}` : who;
}

export function BreakupQueue({ initialDrafts }: { initialDrafts: PendingDraftItem[] }) {
  const reduce = useReducedMotion();
  const [drafts, setDrafts] = useState(initialDrafts);

  if (drafts.length === 0) return null;

  return (
    <section className="rounded-[8px] border border-border bg-card">
      <header className="flex h-10 items-center justify-between border-b border-border px-3">
        <h2 className="text-sm font-medium text-foreground">Ready to close out</h2>
        <span className="text-sm tabular-nums text-muted-foreground">
          {drafts.length} stalled {drafts.length === 1 ? "deal" : "deals"}
        </span>
      </header>
      <p className="border-b border-border px-3 py-2 text-sm text-muted-foreground">
        These deals have gone cold. Scalar drafted a breakup email grounded in the real history - review, edit if
        you want, then approve or dismiss.
      </p>

      <div className="divide-y divide-border">
        <AnimatePresence initial={false}>
            {drafts.map((draft) => (
              <motion.div
                key={draft.id}
                initial={reduce ? false : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0, marginBottom: 0 }}
                transition={{ duration: 0.2, ease: EASE }}
                className="overflow-hidden"
              >
                <DraftCard
                  draft={draft}
                  onDecided={(id) => setDrafts((prev) => prev.filter((d) => d.id !== id))}
                />
              </motion.div>
            ))}
        </AnimatePresence>
      </div>
    </section>
  );
}

function DraftCard({
  draft,
  onDecided,
}: {
  draft: PendingDraftItem;
  onDecided: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState<"approve" | "dismiss" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function approve() {
    setBusy("approve");
    setError(null);
    try {
      const res = await workspaceFetch(`/api/breakup-drafts/${draft.id}/approve`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d.error ?? "Couldn't approve this draft.");
        return;
      }
      playIconSound(Checkmark);
      onDecided(draft.id);
    } finally {
      setBusy(null);
    }
  }

  async function dismiss() {
    setBusy("dismiss");
    setError(null);
    try {
      const res = await workspaceFetch(`/api/breakup-drafts/${draft.id}/dismiss`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d.error ?? "Couldn't dismiss this draft.");
        return;
      }
      onDecided(draft.id);
    } finally {
      setBusy(null);
    }
  }

  async function saveEdit() {
    setBusy("save");
    setError(null);
    try {
      const res = await workspaceFetch(`/api/breakup-drafts/${draft.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject, body }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d.error ?? "Couldn't save your edits.");
        return;
      }
      setEditing(false);
    } finally {
      setBusy(null);
    }
  }

  const disabled = busy !== null;

  return (
    <div className="p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{contactLabel(draft.contact)}</p>
          <p className="text-xs text-muted-foreground">Cold since last touch · status {draft.contact.status}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {!editing && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)} disabled={disabled}>
              <Edit className="size-4" /> Edit
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={dismiss} disabled={disabled}>
            {busy === "dismiss" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Dismiss className="size-4" />}
            Dismiss
          </Button>
          <Button size="sm" onClick={approve} disabled={disabled}>
            {busy === "approve" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Checkmark className="size-4" />}
            Approve
          </Button>
        </div>
      </div>

      {editing ? (
        <div className="mt-3 space-y-2">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} disabled={disabled} maxLength={500} />
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} disabled={disabled} rows={5} maxLength={20000} />
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSubject(draft.subject);
                setBody(draft.body);
                setEditing(false);
              }}
              disabled={disabled}
            >
              Cancel
            </Button>
            <Button size="sm" variant="outline" onClick={saveEdit} disabled={disabled}>
              {busy === "save" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null} Save
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 rounded-[8px] border border-border bg-muted/40 p-3">
          <p className="text-sm font-medium text-foreground">{draft.subject}</p>
          <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{draft.body}</p>
        </div>
      )}

      {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
    </div>
  );
}
