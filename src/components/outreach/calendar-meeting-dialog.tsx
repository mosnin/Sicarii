"use client";

/**
 * Add, see, edit or delete one meeting. Booking with a contact stops that
 * contact's running sequences and moves them forward in the pipeline (the
 * backend does it; the dialog says so before it happens).
 */

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { Delete, Dismiss, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, ErrorLine, Field } from "./inbound-shared";

export type MeetingItem = {
  id: string;
  contactId: string | null;
  title: string;
  startsAt: string;
  endsAt: string | null;
  source: string;
  notes: string | null;
  createdAt: string;
  contact: { id: string; name: string | null; company: string | null } | null;
};

type ContactHit = { id: string; name: string | null; email: string | null; company: string | null };

const SOURCE_LABEL: Record<string, string> = {
  manual: "Added by hand",
  agent: "Recorded by an agent",
  reply_detected: "Found in a reply",
  booking_link: "Booked through a link",
};

/** A Date as the value of a datetime-local input, in local time. */
function toLocalInput(d: Date | null): string {
  if (!d) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function MeetingDialog({
  meeting,
  defaultStart,
  open,
  onOpenChange,
  onSaved,
}: {
  meeting: MeetingItem | null;
  defaultStart: Date | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void> | void;
}) {
  // The dialog unmounts its content when closed, so the form starts fresh on every open.
  return (
    <Dialog open={open} onOpenChange={(d) => onOpenChange(d.open)}>
      <DialogContent size="sm">
        <MeetingForm key={meeting?.id ?? "new"} meeting={meeting} defaultStart={defaultStart} onClose={() => onOpenChange(false)} onSaved={onSaved} />
      </DialogContent>
    </Dialog>
  );
}

function initialStart(defaultStart: Date | null): Date {
  const s = defaultStart ? new Date(defaultStart) : new Date();
  // A clicked hour slot is used as is; "now" rounds up to the next whole hour.
  if (s.getMinutes() || s.getSeconds() || s.getMilliseconds()) {
    s.setHours(s.getHours() + 1, 0, 0, 0);
    // Late at night or early morning, suggest 10:00 on the next working morning instead.
    if (s.getHours() >= 20) s.setDate(s.getDate() + 1);
    if (s.getHours() >= 20 || s.getHours() < 8) s.setHours(10, 0, 0, 0);
  }
  return s;
}

function MeetingForm({
  meeting,
  defaultStart,
  onClose,
  onSaved,
}: {
  meeting: MeetingItem | null;
  defaultStart: Date | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const isNew = !meeting;
  const onOpenChange = (o: boolean) => {
    if (!o) onClose();
  };
  const [title, setTitle] = useState(meeting?.title ?? "");
  const [startsAt, setStartsAt] = useState(() => toLocalInput(meeting ? new Date(meeting.startsAt) : initialStart(defaultStart)));
  const [endsAt, setEndsAt] = useState(() =>
    meeting ? toLocalInput(meeting.endsAt ? new Date(meeting.endsAt) : null) : toLocalInput(new Date(initialStart(defaultStart).getTime() + 30 * 60_000)),
  );
  const [notes, setNotes] = useState(meeting?.notes ?? "");
  const [contact, setContact] = useState<ContactHit | null>(meeting?.contact ? { ...meeting.contact, email: null } : null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ q: string; hits: ContactHit[] }>({ q: "", hits: [] });
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const hits = found.q === query.trim() && query.trim().length >= 2 ? found.hits : [];

  // Contact search, debounced.
  useEffect(() => {
    const q = query.trim();
    if (!isNew || q.length < 2) return;
    const t = setTimeout(async () => {
      try {
        const d = await api<{ contacts: ContactHit[] }>(`/api/contacts?q=${encodeURIComponent(q)}`);
        setFound({ q, hits: d.contacts.slice(0, 6) });
      } catch {
        setFound({ q, hits: [] });
      }
    }, 250);
    return () => clearTimeout(t);
  }, [query, isNew]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy("save");
    setError(null);
    try {
      const start = new Date(startsAt);
      const end = endsAt ? new Date(endsAt) : null;
      if (Number.isNaN(start.getTime())) throw new Error("Pick a start time.");
      if (end && end <= start) throw new Error("The meeting has to end after it starts.");
      if (isNew) {
        const d = await api<{ stoppedEnrollments: number; movedEntries: unknown[] }>("/api/meetings", {
          method: "POST",
          json: { title, startsAt: start.toISOString(), endsAt: end?.toISOString() ?? null, contactId: contact?.id ?? null, notes: notes.trim() || null },
        });
        await onSaved();
        const parts: string[] = [];
        if (d.stoppedEnrollments > 0) parts.push(`stopped ${d.stoppedEnrollments} sequence${d.stoppedEnrollments === 1 ? "" : "s"}`);
        if (d.movedEntries.length > 0) parts.push(`moved ${d.movedEntries.length} deal${d.movedEntries.length === 1 ? "" : "s"} to Replying`);
        if (parts.length) setResult(`Booked. Scalar ${parts.join(" and ")}.`);
        else onOpenChange(false);
      } else {
        await api(`/api/meetings/${meeting.id}`, {
          method: "PATCH",
          json: { title, startsAt: start.toISOString(), endsAt: end?.toISOString() ?? null, notes: notes.trim() || null },
        });
        await onSaved();
        onOpenChange(false);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!meeting) return;
    setBusy("delete");
    setError(null);
    try {
      await api(`/api/meetings/${meeting.id}`, { method: "DELETE" });
      playIconSound(Delete);
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {result ? (
        <>
          <DialogHeader title="Meeting booked" description={result} />
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </DialogFooter>
        </>
      ) : (
        <form onSubmit={save} className="flex min-h-0 flex-col">
          <DialogHeader
            title={isNew ? "Add a meeting" : "Meeting"}
            description={meeting ? (SOURCE_LABEL[meeting.source] ?? meeting.source) : "Times are in your local time."}
          />
          <DialogBody className="space-y-3">
            <Field label="Title">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} required autoFocus={isNew} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Starts">
                <Input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} required />
              </Field>
              <Field label="Ends (optional)">
                <Input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
              </Field>
            </div>
            {isNew ? (
              <Field label="Contact (optional)" hint={contact ? "Their running sequences stop and their deals move forward to Replying." : undefined}>
                {contact ? (
                  <span className="flex h-8 items-center justify-between gap-2 rounded-[4px] border border-border px-2.5 text-sm">
                    <span className="truncate">
                      {contact.name || contact.email || "Unnamed"}
                      {contact.company ? <span className="text-fg-tertiary"> · {contact.company}</span> : null}
                    </span>
                    <Button type="button" size="icon-xs" variant="ghost" onClick={() => setContact(null)} aria-label="Remove contact">
                      <Dismiss className="size-3.5" />
                    </Button>
                  </span>
                ) : (
                  <span className="relative block">
                    <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, email or company" role="combobox" aria-expanded={hits.length > 0} aria-controls="meeting-contact-hits" aria-autocomplete="list" />
                    {hits.length > 0 ? (
                      <ul id="meeting-contact-hits" role="listbox" className="absolute inset-x-0 top-9 z-10 max-h-56 overflow-auto rounded-[8px] border border-border bg-popover p-1 shadow-lg">
                        {hits.map((h) => (
                          <li key={h.id} role="option" aria-selected={false}>
                            <button
                              type="button"
                              onClick={() => {
                                setContact(h);
                                setQuery("");
                              }}
                              className="block w-full truncate rounded-[4px] px-2 py-1.5 text-left text-sm hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                            >
                              {h.name || h.email || "Unnamed"}
                              <span className="text-fg-tertiary">{[h.company, h.name ? h.email : null].filter(Boolean).map((x) => ` · ${x}`).join("")}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </span>
                )}
              </Field>
            ) : meeting?.contact ? (
              <p className="text-sm text-fg-secondary">
                With{" "}
                <Link href={`/crm/${meeting.contact.id}`} className="text-primary hover:underline">
                  {meeting.contact.name || "this contact"}
                </Link>
                {meeting.contact.company ? ` at ${meeting.contact.company}` : ""}
              </p>
            ) : null}
            <Field label="Notes">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={10000} />
            </Field>
            <ErrorLine message={error} />
          </DialogBody>
          <DialogFooter className="sm:justify-between">
            {!isNew ? (
              confirmDelete ? (
                <div className="flex items-center gap-2">
                  <span className="text-sm text-fg-secondary">Delete it?</span>
                  <Button type="button" size="sm" variant="destructive" onClick={remove} disabled={!!busy}>
                    {busy === "delete" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
                    Delete
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDelete(false)} disabled={!!busy}>
                    Keep
                  </Button>
                </div>
              ) : (
                <Button type="button" variant="ghost" onClick={() => setConfirmDelete(true)} disabled={!!busy}>
                  <Delete className="size-4" /> Delete
                </Button>
              )
            ) : (
              <span />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={!!busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={!!busy || !title.trim() || !startsAt}>
                {busy === "save" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
                {isNew ? "Add meeting" : "Save"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      )}
    </>
  );
}
