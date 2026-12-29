"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogContent,
  DialogBody,
  DialogFooter,
} from "@/components/ui/dialog";
import { EvidenceText, EvidenceNotes, needsProof } from "./copy-evidence";
import type { OutboxRow } from "@/lib/outreach/review-queue";
import { fmtDateTime, plural } from "./outbox-format";

type Decision = "mark-sent" | "not-sent" | "gmail";
export type Confirmation = { action: "batch"; rows: OutboxRow[] } | { action: Decision; row: OutboxRow };
type Props = {
  item?: Confirmation;
  handoff?: string;
  disabled: boolean;
  onClose: () => void;
  onBatch: (batch: OutboxRow[]) => void;
  onDecision: (row: OutboxRow, action: Decision) => void;
};

export function ReviewDialogs(props: Props) {
  if (!props.item) return null;
  return (
    <Dialog
      open
      onOpenChange={(e) => {
        if (!e.open && !props.disabled) props.onClose();
      }}
    >
      {props.item.action === "batch" ? (
        <Batch {...props} rows={props.item.rows} />
      ) : props.item.action === "gmail" ? (
        <Gmail {...props} row={props.item.row} />
      ) : (
        <Reconcile {...props} row={props.item.row} action={props.item.action} />
      )}
    </Dialog>
  );
}

function Batch({ rows, disabled, onClose, onBatch }: Props & { rows: OutboxRow[] }) {
  const [selected, choose] = useState(() => new Set<string>());
  const count = selected.size;
  const selectable = rows.filter((row) => !needsProof(row));
  return (
    <DialogContent size="xl">
      <DialogHeader>
        <DialogTitle>Review this batch</DialogTitle>
        <DialogDescription>
          Check the recipient, sender and copy on {plural(rows.length, "draft")}.
          {selectable.length < rows.length && " Drafts that need evidence stay out of this selection."}
          Selected messages that pass may leave at the next send window. A changed draft stops this batch.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="flex items-center justify-between gap-2 pb-2">
          <div className="flex items-center gap-2">
            <Checkbox
              aria-label="Select this page"
              checked={count > 0 && count === selectable.length ? true : count > 0 ? "indeterminate" : false}
              disabled={disabled || !selectable.length}
              onCheckedChange={(e) => choose(new Set(e.checked ? selectable.map((r) => r.id) : []))}
            />
            <span className="text-xs">Select this page</span>
          </div>
          <span className="text-xs text-fg-secondary tabular-nums">{count} selected</span>
        </div>
        <ul className="divide-y divide-border border-y border-border">
          {rows.map((r) => (
            <li key={r.id} className="flex min-w-0 items-start gap-3 py-2">
              <Checkbox
                aria-label={"Select " + r.toAddr}
                className="mt-1"
                checked={selected.has(r.id)}
                disabled={disabled || needsProof(r)}
                onCheckedChange={(e) =>
                  choose((old) => {
                    const next = new Set(old);
                    if (e.checked) next.add(r.id);
                    else next.delete(r.id);
                    return next;
                  })
                }
              />
              <details className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
                <summary className="cursor-pointer font-medium">
                  {r.toAddr}
                  {needsProof(r) && (
                    <span className="ml-2 text-xs font-normal text-destructive">Needs evidence</span>
                  )}
                  <span className="block font-normal text-fg-secondary">
                    <EvidenceText row={r} field="subject" />
                  </span>
                </summary>
                <p className="mt-2 text-xs text-fg-secondary">
                  From {r.from ?? "an eligible workspace inbox"} · Revision {r.review.revision}
                </p>
                <p className="mt-2 whitespace-pre-wrap">
                  <EvidenceText row={r} field="body" />
                  {r.footer}
                </p>
                <EvidenceNotes row={r} />
                {r.signatureHtml && <pre className="mt-2 whitespace-pre-wrap text-xs">{r.signatureHtml}</pre>}
              </details>
            </li>
          ))}
        </ul>
      </DialogBody>
      <DialogFooter>
        <Button size="sm" variant="outline" onClick={onClose} disabled={disabled}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={disabled || !count}
          onClick={() => onBatch(selectable.filter((r) => selected.has(r.id)))}
        >
          Approve selected ({count})
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function Gmail({ row, handoff, disabled, onDecision, onClose }: Props & { row: OutboxRow }) {
  const [checked, check] = useState(false);
  return (
    <DialogContent size="sm">
      <DialogHeader>
        <DialogTitle>{handoff ? "Reserved for Gmail" : "Use Gmail for this message?"}</DialogTitle>
        <DialogDescription>
          {handoff
            ? "Scalar has stopped automatic delivery. Open Gmail once, verify the account and check the Sent folder before recording the result in Check delivery."
            : "Reserve one sending slot and stop automatic delivery. Opening the draft shares the recipient, subject and text with Google. Gmail handles signatures and cannot add Scalar’s campaign headers."}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
          <p className="font-medium">{row.subject}</p>
          <p>From {row.gmail?.email}</p>
          <p>To {row.toAddr}</p>
          {!handoff && row.gmailProblem && (
            <p className="mt-4 text-fg-secondary" role="status">
              {row.gmailProblem}
            </p>
          )}
          {!handoff && !row.gmailProblem && (
            <div className="mt-4 flex items-start gap-2">
              <Checkbox
                aria-labelledby="gmail-checked"
                disabled={disabled}
                checked={checked}
                onCheckedChange={(e) => check(e.checked === true)}
                className="mt-0.5"
              />
              <span id="gmail-checked">
                I can use this Gmail account and will confirm the delivery result in Scalar.
              </span>
            </div>
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button size="sm" variant="outline" disabled={disabled} onClick={onClose}>
          {handoff ? "Close" : "Cancel"}
        </Button>
        {handoff ? (
          <Button size="sm" asChild>
            <a
              href={handoff}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => window.setTimeout(onClose, 0)}
            >
              Continue to Gmail
            </a>
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!checked || disabled || !!row.gmailProblem}
            onClick={() => onDecision(row, "gmail")}
          >
            Reserve message
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

function Reconcile({
  row,
  action,
  disabled,
  onClose,
  onDecision,
}: Props & { row: OutboxRow; action: Decision }) {
  const sent = action === "mark-sent";
  const [checked, check] = useState(false);
  return (
    <DialogContent size="sm">
      <DialogHeader>
        <DialogTitle>{sent ? "Record a sent email?" : "Close as unsent?"}</DialogTitle>
        <DialogDescription>
          Check the sending inbox and provider history first.{" "}
          {sent
            ? "This records the delivery in the CRM and can advance the sequence."
            : "This closes the message without retrying it."}{" "}
          This action sends no email.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
          <p className="font-medium">{row.subject}</p>
          <p>To {row.toAddr}</p>
          {row.from && <p>From {row.from}</p>}
          {row.sentAt && <p className="text-xs text-fg-secondary">Last attempt {fmtDateTime(row.sentAt)}</p>}
        </div>
        <div className="mt-4 flex items-start gap-2">
          <Checkbox
            aria-labelledby="delivery-checked"
            disabled={disabled}
            checked={checked}
            onCheckedChange={(e) => check(e.checked === true)}
            className="mt-0.5"
          />
          <span id="delivery-checked" className="text-sm">
            {sent ? "I verified that this message was sent." : "I verified that this message was not sent."}
          </span>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button size="sm" variant="outline" onClick={onClose} disabled={disabled}>
          Cancel
        </Button>
        <Button size="sm" disabled={!checked || disabled} onClick={() => onDecision(row, action)}>
          {sent ? "Confirm sent" : "Confirm unsent"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
