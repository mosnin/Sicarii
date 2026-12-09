"use client";

/**
 * OutboxQueue: every email Scalar would send, grouped by where it stands.
 * Waiting for you, Held (with the reasons as sentences), Approved and
 * scheduled, Sent today, and Failed or maybe sent. A row opens to "Why Scalar
 * picked this person" first, then the email, then the decision. Approve, edit
 * and reject are human actions calling the REST routes; "Open in Gmail" and
 * "Mark as sent" cover sending by hand.
 *
 * Keyboard: J and K move, Enter opens, A approves, E edits, R rejects.
 * A decided row leaves the list at once (optimistic) and the page refreshes;
 * a row is hidden only while its status is the one it had when decided, so
 * after the refresh an approved email reappears under "Approved".
 */

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Checkmark, Dismiss, Edit, Mail, Open, Send, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { CrmAvatar } from "@/components/dashboard/crm-avatar";
import { Group, GroupList } from "@/components/dashboard/group-list";
import { KIND_LABEL, api, contactName, fmtDateTime, plural, type HoldReason } from "@/components/outreach/outbox-format";

export type OutboxRow = {
  id: string;
  kind: string;
  status: string;
  toAddr: string;
  subject: string;
  body: string;
  whyPicked: string | null;
  holdReasons: HoldReason[];
  approvedBy: string | null;
  notBefore: string | null;
  sentAt: string | null;
  createdAt: string;
  error: string | null;
  composeUrl: string;
  contact: { id: string; name: string | null; email: string | null; company: string | null; title: string | null };
};

type GroupKey = "waiting" | "held" | "scheduled" | "sent" | "failed";

const GROUPS: { key: GroupKey; title: string; statuses: string[] }[] = [
  { key: "waiting", title: "Waiting for you", statuses: ["PENDING_APPROVAL"] },
  { key: "held", title: "Held", statuses: ["HELD"] },
  { key: "scheduled", title: "Approved and scheduled", statuses: ["APPROVED", "SENDING"] },
  { key: "sent", title: "Sent today", statuses: ["SENT"] },
  { key: "failed", title: "Failed or maybe sent", statuses: ["FAILED", "MAYBE_SENT"] },
];

const DECIDABLE = new Set(["PENDING_APPROVAL", "HELD"]);

type Action = "approve" | "reject" | "save" | "cancel" | "mark-sent";

interface ApproveAllResult {
  approved: number;
  approvedIds: string[];
  skipped: { id: string; issues: HoldReason[] }[];
}

function isTyping(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

function rowDomId(id: string) {
  return `outbox-row-${id}`;
}

export function OutboxQueue({ rows, focusId, autopilot }: { rows: OutboxRow[]; focusId: string | null; autopilot: boolean }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  // id -> the status it had when decided. Hidden only while that still holds.
  const [hidden, setHidden] = useState<Map<string, string>>(() => new Map());
  const [expanded, setExpanded] = useState<string | null>(focusId);
  const [selected, setSelected] = useState<string | null>(focusId);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ id: string; action: Action } | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [allBusy, setAllBusy] = useState(false);
  const [allResult, setAllResult] = useState<ApproveAllResult | null>(null);

  const visible = useMemo(() => rows.filter((r) => hidden.get(r.id) !== r.status), [rows, hidden]);
  const groups = useMemo(
    () => GROUPS.map((g) => ({ ...g, rows: visible.filter((r) => g.statuses.includes(r.status)) })).filter((g) => g.rows.length > 0),
    [visible],
  );
  const order = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const waitingCount = visible.filter((r) => r.status === "PENDING_APPROVAL").length;

  const refresh = useCallback(() => startTransition(() => router.refresh()), [router]);

  const hide = useCallback((row: OutboxRow) => {
    setHidden((m) => new Map(m).set(row.id, row.status));
  }, []);

  const act = useCallback(
    async (row: OutboxRow, action: Exclude<Action, "save">) => {
      setBusy({ id: row.id, action });
      setRowError(null);
      setNotice(null);
      const r = await api<{ email?: { status: string }; issues?: HoldReason[] }>(`/api/outreach/outbox/${row.id}/${action}`, { body: {} });
      setBusy(null);
      if (!r.ok) {
        setRowError({ id: row.id, text: r.error ?? "That didn't work. Try again." });
        return;
      }
      const name = contactName(row.contact, row.toAddr);
      if (action === "approve") {
        const issues = r.data?.issues ?? [];
        if (issues.length) {
          setNotice(`Held the email to ${name}: ${issues.map((i) => i.message).join(" ")}`);
          refresh();
          return;
        }
        playIconSound(Checkmark);
        setNotice(`Approved the email to ${name}. It goes out in office hours.`);
      } else if (action === "reject") {
        setNotice(`Rejected the email to ${name}. It won't be sent.`);
      } else if (action === "cancel") {
        setNotice(`Pulled back the email to ${name}. It won't be sent.`);
      } else if (action === "mark-sent") {
        setNotice(`Marked the email to ${name} as sent and logged it on the contact.`);
      }
      hide(row);
      setEditing(null);
      // Keep the selection moving down the list.
      const i = order.findIndex((o) => o.id === row.id);
      const next = order[i + 1] ?? order[i - 1] ?? null;
      setSelected(next?.id ?? null);
      if (expanded === row.id) setExpanded(null);
      refresh();
    },
    [order, expanded, hide, refresh],
  );

  async function save(row: OutboxRow, patch: { toAddr: string; subject: string; body: string }) {
    setBusy({ id: row.id, action: "save" });
    setRowError(null);
    const r = await api(`/api/outreach/outbox/${row.id}`, { method: "PATCH", body: patch });
    setBusy(null);
    if (!r.ok) {
      setRowError({ id: row.id, text: r.error ?? "Couldn't save your edits." });
      return;
    }
    setEditing(null);
    setNotice(`Saved. The email to ${contactName(row.contact, row.toAddr)} waits for your approval.`);
    refresh();
  }

  async function approveAll() {
    setAllBusy(true);
    setNotice(null);
    setAllResult(null);
    const r = await api<ApproveAllResult>("/api/outreach/outbox/approve-all", { body: {} });
    setAllBusy(false);
    if (!r.ok || !r.data) {
      setNotice(r.error ?? "Couldn't approve. Try again.");
      return;
    }
    const res = r.data;
    if (res.approved) playIconSound(Checkmark);
    setHidden((m) => {
      const next = new Map(m);
      for (const id of res.approvedIds) next.set(id, "PENDING_APPROVAL");
      return next;
    });
    setAllResult(res);
    refresh();
  }

  // J/K move, Enter opens, A/E/R decide. Ignored while typing or in a dialog.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector("[data-slot=dialog-content]")) return;
      const key = e.key.toLowerCase();
      if (!["j", "k", "a", "e", "r", "enter"].includes(key)) return;
      if (order.length === 0) return;
      const i = selected ? order.findIndex((o) => o.id === selected) : -1;
      if (key === "j" || key === "k") {
        e.preventDefault();
        const ni = key === "j" ? Math.min(order.length - 1, i + 1) : Math.max(0, i < 0 ? 0 : i - 1);
        const id = order[ni].id;
        setSelected(id);
        const el = document.getElementById(rowDomId(id));
        el?.focus({ preventScroll: true });
        el?.scrollIntoView({ block: "nearest" });
        return;
      }
      const row = i >= 0 ? order[i] : null;
      if (!row) return;
      if (key === "enter") {
        // A focused row button handles Enter itself.
        if (e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement) return;
        e.preventDefault();
        setExpanded((x) => (x === row.id ? null : row.id));
        return;
      }
      if (!DECIDABLE.has(row.status) || busy) return;
      e.preventDefault();
      if (key === "a") void act(row, "approve");
      else if (key === "r") void act(row, "reject");
      else if (key === "e") {
        setExpanded(row.id);
        setEditing(row.id);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, selected, busy, act]);

  if (visible.length === 0) {
    return (
      <div className="rounded-[8px] border border-dashed border-border">
        <EmptyState
          icon={Mail}
          title="Nothing waiting for you"
          description={
            autopilot
              ? "Autopilot is on, so checked emails go out on their own. New drafts that need you will land here."
              : "When Scalar drafts an email from a campaign or a reply, it waits here for your approval."
          }
          action={
            <Button size="sm" variant="outline" asChild>
              <Link href="/campaigns">Go to campaigns</Link>
            </Button>
          }
        />
        {notice && (
          <p role="status" className="border-t border-border px-3 py-2 text-xs text-fg-secondary">
            {notice}
          </p>
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <p className="text-sm text-fg-secondary">
          {waitingCount ? (
            <>
              <span className="font-medium text-foreground tabular-nums">{plural(waitingCount, "email")}</span> waiting for you
            </>
          ) : (
            "Nothing waiting for you right now"
          )}
        </p>
        <div className="flex items-center gap-3">
          <p className="hidden text-xs text-fg-light md:block" aria-hidden>
            J K move · Enter open · A approve · E edit · R reject
          </p>
          {waitingCount > 0 && (
            <Button size="sm" onClick={approveAll} disabled={allBusy}>
              {allBusy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Checkmark className="size-4" />}
              Approve all that pass
            </Button>
          )}
        </div>
      </div>

      {(notice || allResult) && (
        <div role="status" className="mb-3 rounded-[8px] border border-border bg-surface px-3 py-2 text-sm text-fg-secondary">
          {allResult ? (
            <>
              <p>
                <span className="font-medium text-foreground">
                  Approved {plural(allResult.approved, "email")}.
                </span>{" "}
                {allResult.skipped.length
                  ? `${plural(allResult.skipped.length, "email")} didn't pass the checks and still wait${allResult.skipped.length === 1 ? "s" : ""} for you:`
                  : "Every waiting email passed the checks."}
              </p>
              {allResult.skipped.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-xs">
                  {allResult.skipped.slice(0, 8).map((s) => {
                    const row = byId.get(s.id);
                    return (
                      <li key={s.id}>
                        <span className="text-foreground">{row ? contactName(row.contact, row.toAddr) : "An email"}</span>:{" "}
                        {s.issues.map((x) => x.message).join(" ")}
                      </li>
                    );
                  })}
                  {allResult.skipped.length > 8 && <li>And {allResult.skipped.length - 8} more.</li>}
                </ul>
              )}
            </>
          ) : (
            <p>{notice}</p>
          )}
        </div>
      )}

      <div className="-mx-3 sm:-mx-6 lg:-mx-8">
        <GroupList label="Outbox">
          {groups.map((g) => (
            <Group key={g.key} title={g.title} count={g.rows.length} defaultOpen={g.key !== "sent"}>
              {g.rows.map((row) => (
                <OutboxItem
                  key={row.id}
                  row={row}
                  selected={selected === row.id}
                  expanded={expanded === row.id}
                  editing={editing === row.id}
                  busy={busy?.id === row.id ? busy.action : null}
                  anyBusy={busy !== null}
                  error={rowError?.id === row.id ? rowError.text : null}
                  onToggle={() => {
                    setSelected(row.id);
                    setExpanded((x) => (x === row.id ? null : row.id));
                  }}
                  onEdit={(on) => setEditing(on ? row.id : null)}
                  onAct={(a) => void act(row, a)}
                  onSave={(p) => void save(row, p)}
                />
              ))}
            </Group>
          ))}
        </GroupList>
      </div>
    </div>
  );
}

function rowValue(row: OutboxRow): string {
  switch (row.status) {
    case "APPROVED":
      return row.notBefore ? `Not before ${fmtDateTime(row.notBefore)}` : "Next send window";
    case "SENDING":
      return "Sending now";
    case "SENT":
      return fmtDateTime(row.sentAt);
    case "FAILED":
      return "Failed";
    case "MAYBE_SENT":
      return "Maybe sent";
    default:
      return fmtDateTime(row.createdAt);
  }
}

function OutboxItem({
  row,
  selected,
  expanded,
  editing,
  busy,
  anyBusy,
  error,
  onToggle,
  onEdit,
  onAct,
  onSave,
}: {
  row: OutboxRow;
  selected: boolean;
  expanded: boolean;
  editing: boolean;
  busy: Action | null;
  anyBusy: boolean;
  error: string | null;
  onToggle: () => void;
  onEdit: (on: boolean) => void;
  onAct: (a: Exclude<Action, "save">) => void;
  onSave: (p: { toAddr: string; subject: string; body: string }) => void;
}) {
  const name = contactName(row.contact, row.toAddr);
  const panelId = `${rowDomId(row.id)}-panel`;
  const decidable = DECIDABLE.has(row.status);

  return (
    <div className={cn(selected && "bg-[color-mix(in_oklab,var(--primary)_10%,transparent)]")}>
      <button
        type="button"
        id={rowDomId(row.id)}
        className="glist-row w-full cursor-pointer text-left"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onToggle}
      >
        <CrmAvatar label={name} shape="circle" size={20} />
        <span className="glist-main">
          <span className="glist-line">
            <span className="glist-name">{name}</span>
          </span>
          <span className="glist-meta">
            {row.contact.company && (
              <span className="glist-pill">
                <span>{row.contact.company}</span>
              </span>
            )}
            <span className="glist-pill is-wide">
              <span>{KIND_LABEL[row.kind] ?? row.kind}</span>
            </span>
            {row.holdReasons.length > 0 && row.status === "HELD" && (
              <span className="glist-pill">
                <span>{plural(row.holdReasons.length, "reason")}</span>
              </span>
            )}
            {row.approvedBy === "autopilot" && (
              <span className="glist-pill">
                <span>Autopilot</span>
              </span>
            )}
            <span className="min-w-0 truncate text-fg-tertiary">{row.subject}</span>
          </span>
        </span>
        <span className="glist-value" suppressHydrationWarning>
          {rowValue(row)}
        </span>
      </button>

      {expanded && (
        <div id={panelId} className="space-y-3 border-b border-border px-3 pb-4 pt-1 sm:pl-13.5 sm:pr-6">
          <section>
            <h3 className="twenty-label">Why Scalar picked this person</h3>
            <p className="mt-0.5 max-w-3xl text-sm text-foreground">
              {row.whyPicked ||
                (row.kind === "REPLY" || row.kind === "LEAD_ANSWER"
                  ? `${name} wrote in, so this answers them.`
                  : row.kind === "MANUAL"
                    ? "Written by hand, by you or one of your agents."
                    : "Scalar didn't record a reason for this one.")}
            </p>
            {row.contact.title && <p className="text-xs text-fg-tertiary">{[row.contact.title, row.contact.company].filter(Boolean).join(" at ")}</p>}
          </section>

          {row.status === "HELD" && row.holdReasons.length > 0 && (
            <section>
              <h3 className="twenty-label">Held because</h3>
              <ul className="mt-0.5 space-y-0.5 text-sm text-foreground">
                {row.holdReasons.map((h, i) => (
                  <li key={`${h.code}-${i}`}>{h.message}</li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-fg-tertiary">Edit the email to fix it, or approve again once the cause is gone.</p>
            </section>
          )}

          {(row.status === "FAILED" || row.status === "MAYBE_SENT") && (
            <section>
              <h3 className="twenty-label">{row.status === "FAILED" ? "What went wrong" : "Not confirmed"}</h3>
              <p className="mt-0.5 text-sm text-foreground">
                {row.status === "MAYBE_SENT"
                  ? "Scalar handed this to your inbox but never got a confirmation. Check your Sent folder: if it's there, mark it as sent."
                  : row.error || "The inbox refused this email."}
              </p>
            </section>
          )}

          {editing ? (
            <EmailEditor row={row} busy={busy === "save"} onCancel={() => onEdit(false)} onSave={onSave} />
          ) : (
            <section className="max-w-3xl rounded-[8px] border border-border bg-background">
              <dl className="divide-y divide-border text-sm">
                <div className="flex gap-2 px-3 py-1.5">
                  <dt className="w-14 shrink-0 text-fg-tertiary">To</dt>
                  <dd className="min-w-0 break-all text-foreground">{row.toAddr}</dd>
                </div>
                <div className="flex gap-2 px-3 py-1.5">
                  <dt className="w-14 shrink-0 text-fg-tertiary">Subject</dt>
                  <dd className="min-w-0 font-medium text-foreground">{row.subject}</dd>
                </div>
              </dl>
              <p className="whitespace-pre-wrap border-t border-border px-3 py-2.5 text-sm text-foreground">{row.body}</p>
            </section>
          )}

          {!editing && (
            <div className="flex flex-wrap items-center gap-1.5">
              {decidable && (
                <>
                  <Button size="sm" onClick={() => onAct("approve")} disabled={anyBusy}>
                    {busy === "approve" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Checkmark className="size-4" />}
                    Approve
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => onEdit(true)} disabled={anyBusy}>
                    <Edit className="size-4" /> Edit
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => onAct("reject")} disabled={anyBusy}>
                    {busy === "reject" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Dismiss className="size-4" />}
                    Reject
                  </Button>
                </>
              )}
              {row.status === "APPROVED" && (
                <Button size="sm" variant="outline" onClick={() => onAct("cancel")} disabled={anyBusy}>
                  {busy === "cancel" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Dismiss className="size-4" />}
                  Pull back
                </Button>
              )}
              {row.status !== "SENT" && row.status !== "SENDING" && (
                <>
                  <span className="mx-1 hidden h-4 w-px bg-border sm:inline-block" aria-hidden />
                  <Button size="sm" variant="ghost" asChild>
                    <a href={row.composeUrl} target="_blank" rel="noopener noreferrer">
                      <Open className="size-4" /> Open in Gmail
                    </a>
                  </Button>
                  {row.status !== "APPROVED" && (
                    <Button size="sm" variant="ghost" onClick={() => onAct("mark-sent")} disabled={anyBusy}>
                      {busy === "mark-sent" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Send className="size-4" />}
                      Mark as sent
                    </Button>
                  )}
                </>
              )}
              {row.status === "SENT" && <Badge variant="success">Sent</Badge>}
            </div>
          )}

          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
      )}
    </div>
  );
}

function EmailEditor({
  row,
  busy,
  onCancel,
  onSave,
}: {
  row: OutboxRow;
  busy: boolean;
  onCancel: () => void;
  onSave: (p: { toAddr: string; subject: string; body: string }) => void;
}) {
  const [toAddr, setTo] = useState(row.toAddr);
  const [subject, setSubject] = useState(row.subject);
  const [body, setBody] = useState(row.body);
  const ready = toAddr.trim() && subject.trim() && body.trim();

  return (
    <form
      className="max-w-3xl space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSave({ toAddr: toAddr.trim(), subject: subject.trim(), body: body.trim() });
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
    >
      <label className="block">
        <span className="twenty-label">To</span>
        <Input type="email" value={toAddr} onChange={(e) => setTo(e.target.value)} maxLength={320} disabled={busy} className="mt-1" />
      </label>
      <label className="block">
        <span className="twenty-label">Subject</span>
        <Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={500} disabled={busy} className="mt-1" autoFocus />
      </label>
      <label className="block">
        <span className="twenty-label">Body</span>
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={8} maxLength={20000} disabled={busy} className="mt-1" />
      </label>
      <p className="text-xs text-fg-tertiary">Saving sends it back to waiting, so you can approve the new version.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" size="sm" variant="outline" disabled={busy || !ready}>
          {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          Save
        </Button>
      </div>
    </form>
  );
}
