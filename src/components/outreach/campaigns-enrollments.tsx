"use client";

/**
 * CampaignsEnrollments: who is in the campaign and where each person stands
 * (status, why they stopped, next step, when it's due). Enroll from the
 * campaign's segment or by picking contacts, unenroll, write someone's next
 * step now instead of waiting for the scheduler, and put the people Scalar
 * gave up on back in line ("Retry skipped").
 */

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowSync, Checkmark, Edit, PersonAdd, People, Search, SpinnerArc } from "@/components/jiggicons";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { EmptyState } from "@/components/ui/empty-state";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CrmAvatar } from "@/components/dashboard/crm-avatar";
import { api, contactName, fmtDate, plural } from "@/components/outreach/outbox-format";
import { ENROLLMENT_STATUS, enrollSummary, stopReasonLabel } from "@/components/outreach/campaigns-format";
import type { SegmentOption } from "@/components/outreach/campaigns-create-dialog";

export type EnrollmentItem = {
  id: string;
  status: string;
  stopReason: string | null;
  nextStep: number;
  nextDueAt: string | null;
  whyPicked: string | null;
  contact: { id: string; name: string | null; email: string | null; company: string | null };
};

type EnrollResult = { enrolled: number; skipped: { contactId: string; reason: string }[] };

type WriteResult =
  | { status: "written"; outboundId: string; step: number }
  | { status: "exists"; outboundId: string; step: number }
  | { status: "blocked"; reason: string }
  | { status: "stopped"; reason: string }
  | { status: "unusable"; attempts: number };

const BLOCKED: Record<string, string> = {
  enrollment_not_active: "This person isn't in the sequence any more.",
  enrollment_changed:"Enrollment, permissions or campaign changed. Reload before trying again.",
  step_out_of_range: "Every step in the sequence is already written.",
  previous_step_not_sent: "The previous email hasn't gone out yet. It goes first.",
};

export function CampaignsEnrollments({
  campaignId,
  archived,
  sequenceLength,
  segment,
  enrollments,
  retry,
}: {
  campaignId: string;
  archived: boolean;
  sequenceLength: number;
  segment: SegmentOption | null;
  enrollments: EnrollmentItem[];
  retry: { noTip: number; writeFailed: number };
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; href?: string; error?: boolean } | null>(null);
  const [picking, setPicking] = useState(false);
  const refresh = () => startTransition(() => router.refresh());

  async function enroll(body: { contactIds?: string[]; fromSegment?: boolean }) {
    setBusy(body.fromSegment ? "segment" : "pick");
    setNotice(null);
    const r = await api<EnrollResult>(`/api/outreach/campaigns/${campaignId}/enroll`, { body });
    setBusy(null);
    if (!r.ok || !r.data) {
      setNotice({ text: r.error ?? "Couldn't enroll.", error: true });
      return false;
    }
    setNotice({ text: enrollSummary(r.data) });
    refresh();
    return true;
  }

  async function unenroll(e: EnrollmentItem) {
    setBusy(`un:${e.id}`);
    setNotice(null);
    const r = await api<{ cancelledDrafts: number }>(`/api/outreach/campaigns/${campaignId}/enrollments/${e.contact.id}`, { method: "DELETE" });
    setBusy(null);
    if (!r.ok) return setNotice({ text: r.error ?? "Couldn't remove them.", error: true });
    const n = r.data?.cancelledDrafts ?? 0;
    setNotice({ text: `Removed ${contactName(e.contact)}.${n ? ` ${plural(n, "unsent draft")} cancelled.` : ""}` });
    refresh();
  }

  async function writeNow(e: EnrollmentItem) {
    setBusy(`w:${e.id}`);
    setNotice(null);
    const r = await api<{ result: WriteResult }>(`/api/outreach/campaigns/${campaignId}/write`, { body: { contactId: e.contact.id } });
    setBusy(null);
    if (!r.ok || !r.data) return setNotice({ text: r.error ?? "Couldn't write right now.", error: true });
    const res = r.data.result;
    const who = contactName(e.contact);
    if (res.status === "written") setNotice({ text: `Wrote email ${res.step + 1} for ${who}. It waits in the Outbox.`, href: `/outbox?focus=${res.outboundId}` });
    else if (res.status === "exists") setNotice({ text: `Email ${res.step + 1} for ${who} is already written.`, href: `/outbox?focus=${res.outboundId}` });
    else if (res.status === "blocked") setNotice({ text: BLOCKED[res.reason] ?? `Not written: ${res.reason.replace(/_/g, " ")}.`, error: true });
    else if (res.status === "stopped") setNotice({ text: `Stopped ${who}: ${stopReasonLabel(res.reason)?.toLowerCase()}.`, error: true });
    else setNotice({ text: `Scalar's drafts for ${who} broke your writing rules (${res.attempts} tries). It will try again on the next run.`, error: true });
    refresh();
  }

  async function retryWrites(reason: "no_tip" | "write_failed") {
    setBusy(`retry:${reason}`);
    setNotice(null);
    const r = await api<{ requeued: number; skipped:number; remaining:number }>("/api/outreach/campaigns/retry-writes", { body: { reason, campaignId } });
    setBusy(null);
    if (!r.ok) return setNotice({ text: r.error ?? "Couldn't retry.", error: true });
    const n = r.data?.requeued ?? 0;
    const { skipped=0, remaining=0 } = r.data ?? {};
    const result=n ? `${plural(n, "person", "people")} back in line.` : "No one requeued.";
    const blocked=skipped ? ` ${skipped} skipped for invalid addresses, suppressions or company limits.` : "";
    const more=remaining ? ` Retry again to review the next ${remaining}.` : "";
    setNotice({ text: result + blocked + more });
    refresh();
  }

  const spinner = <SpinnerArc animate="none" className="size-4 animate-spin" />;
  const active = enrollments.filter((e) => e.status === "ACTIVE").length;

  return (
    <section className="rounded-2xl border border-border bg-card">
      <header className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <h2 className="text-sm font-medium text-foreground">
          People <span className="font-normal tabular-nums text-fg-tertiary">{enrollments.length}</span>
          {active > 0 && <span className="font-normal text-fg-tertiary"> · {active} in sequence</span>}
        </h2>
        {!archived && (
          <div className="flex flex-wrap items-center gap-1.5">
            {segment && (
              <Button size="sm" variant="outline" onClick={() => void enroll({ fromSegment: true })} disabled={busy !== null}>
                {busy === "segment" ? spinner : <People className="size-4" />}
                Enroll {segment.name} ({segment.members})
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setPicking(true)} disabled={busy !== null}>
              <PersonAdd className="size-4" /> Add contacts
            </Button>
          </div>
        )}
      </header>

      {(retry.noTip > 0 || retry.writeFailed > 0) && !archived && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-surface px-3 py-2 text-sm text-fg-secondary">
          <span>Scalar skipped some people:</span>
          {retry.noTip > 0 && (
            <Button size="sm" variant="outline" onClick={() => void retryWrites("no_tip")} disabled={busy !== null}>
              {busy === "retry:no_tip" ? spinner : <ArrowSync className="size-4" />}
              Retry {retry.noTip} with nothing to write about
            </Button>
          )}
          {retry.writeFailed > 0 && (
            <Button size="sm" variant="outline" onClick={() => void retryWrites("write_failed")} disabled={busy !== null}>
              {busy === "retry:write_failed" ? spinner : <ArrowSync className="size-4" />}
              Retry {retry.writeFailed} failed writes
            </Button>
          )}
        </div>
      )}

      {notice && (
        <p role="status" className={cn("border-b border-border px-3 py-2 text-sm", notice.error ? "text-destructive" : "text-fg-secondary")}>
          {notice.text}{" "}
          {notice.href && (
            <Link href={notice.href} className="text-primary underline-offset-4 hover:underline">
              Open in Outbox
            </Link>
          )}
        </p>
      )}

      {enrollments.length === 0 ? (
        <EmptyState
          icon={People}
          title="No one in this campaign yet"
          description={
            segment
              ? `Enroll the ${segment.members} people in ${segment.name}, or add contacts one by one.`
              : "Add contacts by hand, or give the campaign a segment and enroll everyone in it."
          }
          action={
            !archived ? (
              <Button size="sm" variant="outline" onClick={() => setPicking(true)}>
                <PersonAdd className="size-4" /> Add contacts
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="divide-y divide-border">
          {enrollments.map((e) => {
            const st = ENROLLMENT_STATUS[e.status] ?? { label: e.status, variant: "outline" as const };
            const reason = stopReasonLabel(e.stopReason);
            const name = contactName(e.contact, "Unnamed contact");
            return (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 sm:flex-nowrap">
                <CrmAvatar label={name} shape="circle" size={20} />
                <div className="min-w-0 flex-1 basis-[calc(100%-2rem)] sm:basis-0">
                  <Link href={`/crm/${e.contact.id}`} className="block truncate text-sm font-medium text-foreground hover:underline">
                    {name}
                  </Link>
                  <p className="truncate text-xs text-fg-tertiary" title={e.whyPicked ?? undefined}>
                    {[e.contact.company, reason].filter(Boolean).join(" · ") || e.contact.email}
                  </p>
                </div>
                <Badge variant={st.variant}>{st.label}</Badge>
                <span className="shrink-0 text-xs tabular-nums text-fg-tertiary sm:w-36" suppressHydrationWarning>
                  {e.status === "ACTIVE"
                    ? `Email ${Math.min(e.nextStep + 1, sequenceLength)} of ${sequenceLength}${e.nextDueAt ? `, due ${fmtDate(e.nextDueAt)}` : ""}`
                    : e.status === "COMPLETED"
                      ? `All ${sequenceLength} sent`
                      : ""}
                </span>
                <div className="flex shrink-0 items-center justify-end gap-1 max-sm:ml-auto sm:w-60">
                  {e.status === "ACTIVE" && !archived && (
                    <>
                    <Button size="sm" variant="ghost" onClick={() => void writeNow(e)} disabled={busy !== null} title="Write this person's next email now">
                      {busy === `w:${e.id}` ? spinner : <Edit className="size-4" />}
                      Write next step now
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void unenroll(e)} disabled={busy !== null}>
                      {busy === `un:${e.id}` && spinner}
                      Remove
                    </Button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {picking && (
        <ContactPicker
          open={picking}
          onOpenChange={setPicking}
          enrolledIds={new Set(enrollments.map((e) => e.contact.id))}
          onEnroll={async (ids) => {
            const ok = await enroll({ contactIds: ids });
            if (ok) setPicking(false);
          }}
          busy={busy === "pick"}
        />
      )}
    </section>
  );
}

type PickContact = { id: string; name: string | null; email: string | null; company: string | null };

function ContactPicker({
  open,
  onOpenChange,
  enrolledIds,
  onEnroll,
  busy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  enrolledIds: Set<string>;
  onEnroll: (ids: string[]) => void | Promise<void>;
  busy: boolean;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PickContact[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Map<string, PickContact>>(() => new Map());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  async function search(q: string) {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    const r = await api<{ contacts: PickContact[] }>(`/api/contacts${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    if (mine !== seq.current) return;
    setLoading(false);
    if (!r.ok || !r.data) return setError(r.error ?? "Couldn't load contacts.");
    setResults(r.data.contacts.slice(0, 100));
  }

  // First page of contacts when the picker opens.
  useEffect(() => {
    let off = false;
    void api<{ contacts: PickContact[] }>("/api/contacts").then((r) => {
      if (off || seq.current > 0) return;
      if (!r.ok || !r.data) setError(r.error ?? "Couldn't load contacts.");
      else setResults(r.data.contacts.slice(0, 100));
    });
    return () => {
      off = true;
    };
  }, []);

  function toggle(c: PickContact) {
    setPicked((m) => {
      const next = new Map(m);
      if (next.has(c.id)) next.delete(c.id);
      else next.set(c.id, c);
      return next;
    });
  }

  return (
    <Dialog open={open} onOpenChange={(d) => onOpenChange(d.open)}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Add contacts</DialogTitle>
          <DialogDescription>Pick people to enroll. Scalar skips anyone without an email, on the never-email list, or already in.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <InputGroup>
            <InputGroupAddon>
              <Search animate="none" className="size-4 text-fg-light" />
            </InputGroupAddon>
            <InputGroupInput
              value={query}
              placeholder="Search by name, email or company"
              aria-label="Search contacts"
              autoFocus
              onChange={(e) => {
                const q = e.target.value;
                setQuery(q);
                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(() => void search(q.trim()), 250);
              }}
            />
          </InputGroup>
          <div className="mt-2 max-h-[45svh] overflow-y-auto rounded-2xl border border-border">
            {error ? (
              <p className="px-3 py-4 text-sm text-destructive">{error}</p>
            ) : results === null || (loading && results.length === 0) ? (
              <p className="px-3 py-4 text-sm text-fg-tertiary">Loading contacts…</p>
            ) : results.length === 0 ? (
              <p className="px-3 py-4 text-sm text-fg-tertiary">{query ? "No contacts match." : "No contacts yet. Add some in the CRM first."}</p>
            ) : (
              <ul className="divide-y divide-border">
                {results.map((c) => {
                  const already = enrolledIds.has(c.id);
                  const on = picked.has(c.id);
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        disabled={already}
                        onClick={() => toggle(c)}
                        className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-hover disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent focus-visible:bg-hover focus-visible:outline-none"
                      >
                        <span
                          className={cn(
                            "flex size-4 shrink-0 items-center justify-center rounded-md border transition-colors",
                            on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background",
                          )}
                          aria-hidden
                        >
                          {on && <Checkmark animate="none" className="size-3" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-foreground">{contactName(c, "Unnamed contact")}</span>
                          <span className="block truncate text-xs text-fg-tertiary">{[c.company, c.email ?? "no email"].filter(Boolean).join(" · ")}</span>
                        </span>
                        {already && <span className="text-xs text-fg-tertiary">Already in</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => void onEnroll([...picked.keys()])} disabled={picked.size === 0 || busy}>
            {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
            Enroll {picked.size ? picked.size : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
