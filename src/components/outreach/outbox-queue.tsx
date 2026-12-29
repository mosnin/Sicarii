"use client";

// Review one exact version or an explicit set. The live desk holds the
// rendered page steady while a message or confirmation is open.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { EvidenceText, EvidenceNotes, needsProof } from "./copy-evidence";
import type { OutboxRow } from "@/lib/outreach/review-queue";
import { ReviewDialogs, type Confirmation } from "./review-dialogs";
import { Checkmark, Dismiss, Edit, Mail, Send, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { CrmAvatar } from "@/components/dashboard/crm-avatar";
import { Group, GroupList } from "@/components/dashboard/group-list";
import {
  KIND_LABEL,
  api,
  contactName,
  fmtDateTime,
  plural,
  type HoldReason,
} from "@/components/outreach/outbox-format";

type GroupKey = "waiting" | "held" | "scheduled" | "sent" | "failed" | "closed";

const GROUPS: { key: GroupKey; title: string; statuses: string[] }[] = [
  { key: "waiting", title: "Waiting for you", statuses: ["PENDING_APPROVAL"] },
  { key: "held", title: "Held", statuses: ["HELD"] },
  { key: "scheduled", title: "Approved and scheduled", statuses: ["APPROVED", "SENDING"] },
  { key: "sent", title: "Sent", statuses: ["SENT"] },
  { key: "closed", title: "Closed", statuses: ["REJECTED", "CANCELLED"] },
  { key: "failed", title: "Check delivery", statuses: ["FAILED", "MAYBE_SENT"] },
];

const DECIDABLE = new Set(["PENDING_APPROVAL", "HELD"]);

type Action = "approve" | "reject" | "save" | "cancel" | "mark-sent" | "not-sent" | "gmail";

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

type Props = {
  rows: OutboxRow[];
  focusId: string | null;
  autopilot: boolean;
  filtered: boolean;
  blocked: boolean;
  pending: boolean;
  stale: boolean;
  onPin: (locked: boolean, writing: boolean) => void;
  refresh: () => void;
};
export function OutboxQueue({
  rows,
  focusId,
  autopilot,
  filtered,
  blocked,
  pending,
  stale,
  onPin,
  refresh,
}: Props) {
  const [confirmation, confirm] = useState<Confirmation>();
  const [handoff, handoffTo] = useState<string>();
  // Hide only an obsolete version, even if the status stays the same.
  const [hidden, setHidden] = useState<Map<string, string>>(() => new Map());
  const [expanded, setExpanded] = useState<string | null>(focusId);
  const [selected, setSelected] = useState<string | null>(focusId);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ id: string; action: Action } | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [allBusy, setAllBusy] = useState(false);
  const [allResult, setAllResult] = useState<ApproveAllResult | null>(null);

  const visible = useMemo(() => rows.filter((r) => hidden.get(r.id) !== r.review.proof), [rows, hidden]);
  const groups = useMemo(
    () =>
      GROUPS.map((g) => ({ ...g, rows: visible.filter((r) => g.statuses.includes(r.status)) })).filter(
        (g) => g.rows.length > 0,
      ),
    [visible],
  );
  const order = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const waitingCount = visible.filter((r) => r.status === "PENDING_APPROVAL").length;

  const waiting = visible.filter((r) => r.status === "PENDING_APPROVAL");
  const disabled = busy !== null || allBusy || blocked;
  function toggle(id: string) {
    if (editing || busy || allBusy) return;
    const next = expanded === id ? null : id;
    setSelected(id);
    setExpanded(next);
    onPin(!!next, false);
  }
  function edit(id: string, on: boolean) {
    setEditing(on ? id : null);
    onPin(true, on);
  }
  function ask(item: Confirmation) {
    confirm(item);
    onPin(true, true);
  }
  function close() {
    confirm(undefined);
    if (handoff) {
      handoffTo(undefined);
      setNotice("Reserved for Gmail. Check the Sent folder, then record the result under Check delivery.");
      setExpanded(null);
      refresh();
      return;
    }
    onPin(!!expanded, false);
  }

  const hide = useCallback((row: OutboxRow) => {
    setHidden((m) => new Map(m).set(row.id, row.review.proof));
  }, []);

  const act = useCallback(
    async (row: OutboxRow, action: Exclude<Action, "save">) => {
      if (disabled) return;
      if ((action === "approve" || action === "gmail") && needsProof(row)) {
        setExpanded(row.id);
        setRowError({ id: row.id, text: "Resolve the flagged claims before approval." });
        return;
      }
      setBusy({ id: row.id, action });
      setAllResult(null);
      onPin(true, true);
      setRowError(null);
      setNotice(null);
      const manual = action === "mark-sent" || action === "not-sent";
      const r = await api<{
        email?: { status: string };
        issues?: HoldReason[];
        mirrored?: boolean;
        composeUrl?: string;
      }>(`/api/outreach/outbox/${row.id}/${action}`, {
        body: {
          review: row.review,
          ...(manual
            ? { confirmed: true }
            : action === "gmail"
              ? { confirmed: true, sender: row.gmail }
              : {}),
        },
      });
      if (r.ok && action === "gmail" && r.data?.composeUrl?.startsWith("https://mail.google.com/mail/?")) {
        setBusy(null);
        hide(row);
        handoffTo(r.data.composeUrl);
        return;
      }
      confirm(undefined);
      setBusy(null);
      if (!r.ok) {
        setExpanded(row.id);
        onPin(true, false);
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
        setNotice(`Approved the email to ${name}. Delivery still depends on current checks.`);
      } else if (action === "reject") {
        setNotice(`Rejected the email to ${name}. It won't be sent.`);
      } else if (action === "cancel") {
        setNotice(`Pulled back the email to ${name}. It won't be sent.`);
      } else if (action === "mark-sent") {
        setNotice(
          r.data?.mirrored
            ? `Marked the email to ${name} as sent and logged it on the contact.`
            : "Marked sent. CRM history is pending. Scalar will retry the record.",
        );
      } else if (action === "not-sent") {
        setNotice("Closed as unsent. No email will be retried.");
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
    [order, expanded, hide, refresh, disabled, onPin],
  );

  async function save(row: OutboxRow, patch: { toAddr: string; subject: string; body: string }) {
    if (disabled) return;
    setBusy({ id: row.id, action: "save" });
    setAllResult(null);
    setRowError(null);
    const r = await api(`/api/outreach/outbox/${row.id}`, {
      method: "PATCH",
      body: { ...patch, review: row.review },
    });
    setBusy(null);
    if (!r.ok) {
      setRowError({ id: row.id, text: r.error ?? "Couldn't save your edits." });
      return;
    }
    setEditing(null);
    setExpanded(null);
    hide(row);
    setNotice("Saved the new version for review.");
    refresh();
  }

  async function approveAll(batch: OutboxRow[]) {
    if (disabled || !batch.length) return;
    setAllBusy(true);
    setNotice(null);
    setAllResult(null);
    const r = await api<ApproveAllResult>("/api/outreach/outbox/approve-all", {
      body: { reviews: batch.map((r) => ({ id: r.id, ...r.review })) },
    });
    close();
    setAllBusy(false);
    if (!r.ok || !r.data) {
      setNotice(r.error ?? "Couldn't approve. Try again.");
      return;
    }
    const res = r.data;
    if (res.approved) playIconSound(Checkmark);
    setHidden((m) => {
      const next = new Map(m);
      for (const r of batch) next.set(r.id, r.review.proof);
      return next;
    });
    setExpanded(null);
    setAllResult(res);
    refresh();
  }

  // J/K move, Enter opens, A/E/R decide. Ignored while typing or in a dialog.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        isTyping(e.target) ||
        editing ||
        confirmation ||
        disabled ||
        e.repeat
      )
        return;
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
        toggle(row.id);
        return;
      }
      if (!DECIDABLE.has(row.status) || busy || stale) return;
      e.preventDefault();
      if ((key === "a" || key === "r") && expanded !== row.id) {
        toggle(row.id);
        return;
      }
      if (key === "a") void act(row, "approve");
      else if (key === "r") void act(row, "reject");
      else if (key === "e") {
        setExpanded(row.id);
        edit(row.id, true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div aria-busy={pending || !!busy || allBusy}>
      <ReviewDialogs
        item={confirmation}
        handoff={handoff}
        disabled={disabled}
        onClose={close}
        onBatch={(batch) => void approveAll(batch)}
        onDecision={(row, action) => void act(row, action)}
      />
      {visible.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
          <p className="text-xs text-fg-secondary">
            {waitingCount ? plural(waitingCount, "draft") + " to review" : plural(visible.length, "message")}
            <span className="hidden sm:inline"> on this page</span>
          </p>
          <div className="flex items-center gap-3">
            <p className="hidden text-xs text-fg-tertiary lg:block" aria-hidden>
              J K move · Enter open · A approve · E edit · R reject
            </p>
            {waitingCount > 0 && (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || !!editing}
                onClick={() => ask({ action: "batch", rows: waiting })}
              >
                Review batch ({waitingCount})
              </Button>
            )}
          </div>
        </div>
      )}
      {!visible.length && !pending && (
        <div className="rounded-lg border border-border">
          <EmptyState
            icon={Mail}
            title={filtered ? "No messages here" : "Nothing waiting for you"}
            description={
              filtered
                ? "Choose another view or change your search."
                : autopilot
                  ? "Autopilot checks eligible sequences. Replies and held drafts still need your review."
                  : "New drafts from campaigns and conversations appear here for review."
            }
            action={
              !filtered ? (
                <Button size="sm" variant="outline" asChild>
                  <Link href="/campaigns">Go to campaigns</Link>
                </Button>
              ) : undefined
            }
          />
        </div>
      )}
      {(notice || allResult) && (
        <div
          role="status"
          className="mb-3 rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg-secondary"
        >
          {allResult ? (
            <>
              <p>
                <span className="font-medium text-foreground">
                  Approved {plural(allResult.approved, "email")}.
                </span>{" "}
                {allResult.skipped.length
                  ? `${plural(allResult.skipped.length, "email")} didn't pass the checks and still wait${allResult.skipped.length === 1 ? "s" : ""} for you:`
                  : "Every selected draft passed the checks."}
              </p>
              {allResult.skipped.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-xs">
                  {allResult.skipped.slice(0, 8).map((s) => {
                    const row = byId.get(s.id);
                    return (
                      <li key={s.id}>
                        <span className="text-foreground">
                          {row ? contactName(row.contact, row.toAddr) : "An email"}
                        </span>
                        : {s.issues.map((x) => x.message).join(" ")}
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
            <Group key={g.key} title={g.title} count={g.rows.length} defaultOpen>
              {g.rows.map((row) => (
                <OutboxItem
                  key={row.id}
                  row={row}
                  selected={selected === row.id}
                  expanded={expanded === row.id}
                  editing={editing === row.id}
                  busy={busy?.id === row.id ? busy.action : null}
                  anyBusy={disabled || !!editing}
                  error={rowError?.id === row.id ? rowError.text : null}
                  onToggle={() => toggle(row.id)}
                  onEdit={(on) => edit(row.id, on)}
                  onAct={(a) =>
                    a === "mark-sent" || a === "not-sent" || a === "gmail"
                      ? ask({ action: a, row })
                      : void act(row, a)
                  }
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

const decisionNames: Record<string, string> = {
  approve: "Approved",
  reject: "Rejected",
  hold: "Held",
  cancel: "Cancelled",
  withdraw: "Approval withdrawn",
  gmail: "Reserved for Gmail",
  edit: "Edited",
  mark_sent: "Verified sent",
  not_sent: "Verified unsent",
};
function rowValue(row: OutboxRow): string {
  switch (row.status) {
    case "APPROVED":
      return row.notBefore ? `Not before ${fmtDateTime(row.notBefore)}` : "Next send window";
    case "SENDING":
      return "Sending now";
    case "SENT":
      return fmtDateTime(row.sentAt);
    case "REJECTED":
      return "Rejected";
    case "CANCELLED":
      return "Cancelled";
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
            {needsProof(row) && (
              <span className="shrink-0 text-xs font-medium text-tag-red">Needs evidence</span>
            )}
            {row.contact.company && !needsProof(row) && (
              <span className="glist-pill">
                <span>{row.contact.company}</span>
              </span>
            )}
            {!needsProof(row) && (
              <span className="glist-pill is-wide">
                <span>{KIND_LABEL[row.kind] ?? row.kind}</span>
              </span>
            )}
            {row.holdReasons.length > 0 && row.status === "HELD" && !needsProof(row) && (
              <span className="glist-pill">
                <span>{plural(row.holdReasons.length, "reason")}</span>
              </span>
            )}
            {row.approvedBy === "autopilot" && !needsProof(row) && (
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
            {row.contact.title && (
              <p className="text-xs text-fg-tertiary">
                {[row.contact.title, row.contact.company].filter(Boolean).join(" at ")}
              </p>
            )}
          </section>

          {row.status === "HELD" && row.holdReasons.length > 0 && (
            <section>
              <h3 className="twenty-label">Held because</h3>
              <ul className="mt-0.5 space-y-0.5 text-sm text-foreground">
                {row.holdReasons.map((h, i) => (
                  <li key={`${h.code}-${i}`}>{h.message}</li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-fg-tertiary">
                Edit the email to fix it, or approve again once the cause is gone.
              </p>
            </section>
          )}

          {(row.status === "FAILED" || row.status === "MAYBE_SENT") && (
            <section>
              <h3 className="twenty-label">
                {row.status === "FAILED" ? "What went wrong" : "Not confirmed"}
              </h3>
              <p className="mt-0.5 text-sm text-foreground">
                {row.status === "MAYBE_SENT"
                  ? "Delivery is uncertain. Check the provider and your Sent folder before recording the outcome. Scalar will not retry this message."
                  : row.error || "The inbox refused this email."}
              </p>
            </section>
          )}

          {row.error &&
            !["MAYBE_SENT", "FAILED"].includes(row.status) &&
            !row.holdReasons.some((h) => h.message === row.error) && (
              <p className="text-xs text-fg-secondary">{row.error}</p>
            )}
          {editing ? (
            <EmailEditor row={row} busy={busy === "save"} onCancel={() => onEdit(false)} onSave={onSave} />
          ) : (
            <section className="max-w-3xl rounded-md border border-border bg-background">
              <dl className="divide-y divide-border text-sm">
                <div className="flex gap-2 px-3 py-1.5">
                  <dt className="w-14 shrink-0 text-fg-tertiary">From</dt>
                  <dd className="min-w-0 text-foreground">
                    {row.from
                      ? row.mailbox?.displayName && row.status !== "SENT"
                        ? row.mailbox.displayName + " · " + row.from
                        : row.from
                      : row.status === "SENT"
                        ? "Not recorded"
                        : "Eligible workspace inbox"}
                  </dd>
                </div>
                <div className="flex gap-2 px-3 py-1.5">
                  <dt className="w-14 shrink-0 text-fg-tertiary">To</dt>
                  <dd className="min-w-0 break-all text-foreground">{row.toAddr}</dd>
                </div>
                <div className="flex gap-2 px-3 py-1.5">
                  <dt className="w-14 shrink-0 text-fg-tertiary">Subject</dt>
                  <dd className="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">
                    <EvidenceText row={row} field="subject" />
                  </dd>
                </div>
              </dl>
              <p className="whitespace-pre-wrap border-t border-border px-3 py-2.5 text-sm text-foreground [overflow-wrap:anywhere]">
                <EvidenceText row={row} field="body" />
                <span className="text-fg-secondary">{row.footer}</span>
              </p>
              <EvidenceNotes row={row} />
              {row.signatureHtml && (
                <details className="border-t border-border p-3 text-xs">
                  <summary className="cursor-pointer">Signature source</summary>
                  <pre className="mt-2 whitespace-pre-wrap">{row.signatureHtml}</pre>
                </details>
              )}
            </section>
          )}

          {!editing && (
            <div className="flex flex-wrap items-center gap-1.5">
              {decidable && (
                <>
                  <Button size="sm" onClick={() => onAct("approve")} disabled={anyBusy || needsProof(row)}>
                    {busy === "approve" ? (
                      <SpinnerArc animate="none" className="size-4 animate-spin" />
                    ) : (
                      <Checkmark className="size-4" />
                    )}
                    Approve
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => onEdit(true)} disabled={anyBusy}>
                    <Edit className="size-4" /> Edit
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => onAct("reject")} disabled={anyBusy}>
                    {busy === "reject" ? (
                      <SpinnerArc animate="none" className="size-4 animate-spin" />
                    ) : (
                      <Dismiss className="size-4" />
                    )}
                    Reject
                  </Button>
                </>
              )}
              {row.status === "APPROVED" && (
                <Button size="sm" variant="outline" onClick={() => onAct("cancel")} disabled={anyBusy}>
                  {busy === "cancel" ? (
                    <SpinnerArc animate="none" className="size-4 animate-spin" />
                  ) : (
                    <Dismiss className="size-4" />
                  )}
                  Pull back
                </Button>
              )}
              {row.gmail && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onAct("gmail")}
                  disabled={anyBusy || needsProof(row)}
                >
                  Open in Gmail
                </Button>
              )}
              {(decidable || row.status === "MAYBE_SENT" || row.status === "FAILED") && (
                <Button size="sm" variant="ghost" onClick={() => onAct("mark-sent")} disabled={anyBusy}>
                  <Send className="size-4" /> Mark as sent
                </Button>
              )}
              {(row.status === "MAYBE_SENT" || row.status === "FAILED") && (
                <Button size="sm" variant="outline" onClick={() => onAct("not-sent")} disabled={anyBusy}>
                  Close as unsent
                </Button>
              )}
              {row.status === "SENT" && <Badge variant="success">Sent</Badge>}
            </div>
          )}

          {row.status === "SENT" && row.mirrorPending && (
            <p role="status" className="text-xs">
              CRM history pending. Only the record will be retried.
            </p>
          )}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <section className="max-w-3xl border-t border-border pt-2 text-xs text-fg-secondary">
            <h3 className="mb-1 font-medium text-foreground">
              Review history · Revision {row.review.revision}
            </h3>
            {!row.decisions.length && <p>No recorded decisions.</p>}
            <ol className="space-y-1">
              {row.decisions.map((d) => (
                <li key={d.revision} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="tabular-nums">v{d.revision}</span>
                  <span>
                    {d.actor} · {decisionNames[d.action] ?? d.action.replaceAll("_", " ")}
                  </span>
                  {d.sourceIds.length > 0 && <span>{plural(d.sourceIds.length, "source")}</span>}
                  {d.reasonCodes.length > 0 && (
                    <span>{d.reasonCodes.map((c) => c.replaceAll("_", " ")).join(", ")}</span>
                  )}
                  <time className="ml-auto tabular-nums" dateTime={d.at} suppressHydrationWarning>
                    {fmtDateTime(d.at)}
                  </time>
                </li>
              ))}
            </ol>
            {row.decisions.length === 8 && <p className="mt-1">Showing the latest eight decisions.</p>}
          </section>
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
        <Input
          type="email"
          value={toAddr}
          onChange={(e) => setTo(e.target.value)}
          maxLength={320}
          disabled={busy}
          className="mt-1"
        />
      </label>
      <label className="block">
        <span className="twenty-label">Subject</span>
        <Input
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          maxLength={500}
          disabled={busy}
          className="mt-1"
          autoFocus
        />
      </label>
      <label className="block">
        <span className="twenty-label">Body</span>
        <Textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={8}
          maxLength={20000}
          disabled={busy}
          className="mt-1"
        />
      </label>
      <p className="text-xs text-fg-tertiary">
        Saving creates a new version for review. Autopilot may approve eligible sequences.
      </p>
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
