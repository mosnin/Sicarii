import {
  Prisma,
  type OutboundEmail,
  type OutreachSettings,
  type OutboundStatus,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { authorizeWork } from "@/lib/sales/authority";
import { announceMail } from "@/lib/sales/live";
import { withEvidence, type Checked } from "./copy-check";
import { sourceIds } from "./copy-evidence";
import { reviewEligibility } from "./review-eligibility";
import { normalizeEmail } from "./suppression";
import type { GateIssue } from "./gate";
import {
  batchSchema,
  changed,
  checkReview,
  reviewRelations,
  stamp,
  type Reviewer,
  type Review,
  type ReviewedRow,
} from "./review-proof";

type Tx = Prisma.TransactionClient;
type Action =
  | "approve"
  | "hold"
  | "edit"
  | "reject"
  | "cancel"
  | "mark_sent"
  | "not_sent"
  | "withdraw"
  | "gmail";
type Request = Review & { id: string };
type Patch = { subject?: string; body?: string; toAddr?: string };
const editable = (r: OutboundEmail) => r.status === "PENDING_APPROVAL" || r.status === "HELD";

export function receipt(
  row: Pick<OutboundEmail, "id" | "reviewRevision"> & Checked,
  actor: string,
  action: Action,
  status: OutboundStatus,
  issues: GateIssue[] = [],
) {
  return {
    emailId: row.id,
    revision: row.reviewRevision + 1,
    actor,
    action,
    status,
    sourceIds: sourceIds(row.evidence),
    reasonCodes: [...new Set(issues.map((i) => i.code))].slice(0, 40),
  };
}

async function fetchRows(db: Tx, ctx: Reviewer, requested: Request[], s: OutreachSettings) {
  const rows = await db.outboundEmail.findMany({
    where: { userId: ctx.userId, id: { in: requested.map((r) => r.id) } },
    include: reviewRelations,
    orderBy: { id: "asc" },
  });
  if (rows.length !== requested.length) changed();
  const checked = await withEvidence(db, ctx.userId, rows);
  const index = new Map(checked.map((r) => [r.id, r]));
  return requested.map((q) => {
    const row = index.get(q.id);
    if (!row) changed();
    checkReview(ctx, row, s, q);
    return row;
  });
}

// No provider calls, inference or compliance refresh inside this transaction.
// Authorize after any delay. Lock in deterministic order. Reject a changed
// selection before writing a single decision, even during a batch review.
export async function commitReview<T>(
  ctx: Reviewer,
  requested: Request[],
  apply: (tx: Tx, rows: ReviewedRow[], settings: OutreachSettings) => Promise<T>,
  reserve = false,
) {
  const { userId, actorId } = ctx;
  const ids = Prisma.join(requested.map((r) => r.id));
  const result = await prisma
    .$transaction(
      async (tx) => {
        const binding = await authorizeWork(tx, { userId, actor: "human:" + actorId });
        if (!binding) throw new OpError("Approve from a connected Admetos workspace.", 403);
        if (reserve)
          await tx.$executeRaw`SELECT 1 FROM outreach_settings WHERE "userId"=${userId} FOR UPDATE`;
        else await tx.$executeRaw`SELECT 1 FROM outreach_settings WHERE "userId"=${userId} FOR SHARE`;
        const s = await tx.outreachSettings.findUnique({ where: { userId } });
        if (!s) changed();
        await tx.$executeRaw`SELECT id FROM outbound_emails WHERE "userId"=${userId} AND id IN (${ids}) ORDER BY id FOR UPDATE`;
        const rows = await fetchRows(tx, ctx, requested, s);
        return apply(tx, rows, s);
      },
      {
        isolationLevel: reserve
          ? Prisma.TransactionIsolationLevel.ReadCommitted
          : Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 10000,
      },
    )
    .catch((e) => {
      if (
        e?.code === "P2034" ||
        e?.meta?.code === "40001" ||
        e?.meta?.driverAdapterError?.cause?.originalCode === "40001"
      )
        changed();
      throw e;
    });
  await announceMail(userId);
  return result;
}

export async function decideBatch(ctx: Reviewer, raw: unknown, one = false) {
  const parsed = batchSchema.safeParse(raw);
  if (!parsed.success || (one && parsed.data.reviews.length !== 1))
    throw new OpError("Review 1 to 200 distinct drafts before approving.", 400);
  const requested = parsed.data.reviews;
  return commitReview(ctx, requested, async (tx, rows, current) => {
    if (rows.some((r) => !editable(r) || (!one && r.status !== "PENDING_APPROVAL"))) changed();
    const checks = await reviewEligibility(tx, rows, current);
    return writeApprovals(tx, ctx, rows, current, checks, one, false);
  });
}

// Both reviewers and the policy worker hold all affected draft rows and
// current membership until every receipt has been recorded.
export async function writeApprovals(
  tx: Tx,
  ctx: Reviewer,
  rows: ReviewedRow[],
  current: OutreachSettings,
  checks: Map<string, GateIssue[]>,
  one: boolean,
  auto: boolean,
) {
  const approvedBy = auto ? "autopilot" : ctx.actorId;
  const approvedIds: string[] = [];
  const skipped: { id: string; issues: GateIssue[] }[] = [];
  const at = new Date();
  const logs = rows.map((row) => {
    const issues = checks.get(row.id)!;
    if (issues.length) skipped.push({ id: row.id, issues });
    else approvedIds.push(row.id);
    return receipt(
      row,
      (auto ? "autopilot:" : "human:") + ctx.actorId,
      issues.length ? "hold" : "approve",
      issues.length ? "HELD" : "APPROVED",
      issues,
    );
  });
  // One ordered set write and one receipt batch, independent of page size.
  const items = rows.map((row) => {
    const issues = checks.get(row.id)!;
    const seal = issues.length ? null : stamp(row, current, approvedBy, at, row.reviewRevision + 1);
    return Prisma.sql`(${row.id}::text,${row.reviewRevision}::int,${seal}::text,${JSON.stringify(issues)}::jsonb)`;
  });
  const count = await tx.$executeRaw`
      UPDATE outbound_emails o SET
        status=(CASE WHEN v.seal IS NULL THEN 'HELD' ELSE 'APPROVED' END)::"OutboundStatus",
        "reviewRevision"=v.rev+1,"updatedAt"=${at},"holdReasons"=v.issues,
        "approvalStamp"=v.seal,"approvedBy"=CASE WHEN v.seal IS NOT NULL THEN ${approvedBy}::text END,
        "approvedAt"=CASE WHEN v.seal IS NOT NULL THEN ${at}::timestamp END, error=NULL
      FROM (VALUES ${Prisma.join(items)}) AS v(id,rev,seal,issues)
      WHERE o.id=v.id AND o."userId"=${ctx.userId} AND o."reviewRevision"=v.rev AND o."claimedAt" IS NULL
        AND o.status IN ('PENDING_APPROVAL','HELD')`;
  if (count !== rows.length) changed();
  await tx.salesMailDecision.createMany({ data: logs });
  const email = one
    ? await tx.outboundEmail.findFirstOrThrow({ where: { userId: ctx.userId, id: rows[0].id } })
    : undefined;
  return {
    approved: approvedIds.length,
    approvedIds,
    skipped,
    ...(one ? { email, issues: checks.get(rows[0].id)! } : {}),
  };
}

type Decision =
  | { action: "edit"; patch: Patch }
  | { action: "cancel" | "reject" | "not_sent" }
  | { action: "mark_sent"; sentAt?: Date };

function patchFor(
  row: ReviewedRow,
  ctx: Reviewer,
  d: Decision,
): Prisma.OutboundEmailUncheckedUpdateInput & { status: OutboundStatus } {
  const expire = { approvedAt: null, approvedBy: null, approvalStamp: null };
  switch (d.action) {
    case "edit": {
      if (!editable(row)) changed();
      const { body, toAddr, subject } = d.patch;
      if (
        !Object.values(d.patch).some((x) => x !== undefined) ||
        Object.values(d.patch).some((x) => x !== undefined && !x.trim())
      )
        throw new OpError("Supply a recipient, subject or body to edit.", 400);
      return {
        ...expire,
        status: "PENDING_APPROVAL",
        holdReasons: [],
        error: null,
        subject: subject?.trim(),
        body: body?.trim(),
        toAddr: toAddr === undefined ? undefined : normalizeEmail(toAddr),
      };
    }
    case "reject":
      if (!editable(row)) changed();
      return { ...expire, status: "REJECTED" };
    case "cancel":
      if (!editable(row) && row.status !== "APPROVED") changed();
      return { ...expire, status: "CANCELLED" };
    case "not_sent":
      if (row.status !== "MAYBE_SENT" && row.status !== "FAILED") changed();
      return { ...expire, status: "CANCELLED", error: "A reviewer confirmed that the message was not sent." };
    case "mark_sent": {
      if (!editable(row) && !["APPROVED", "MAYBE_SENT", "FAILED"].includes(row.status)) changed();
      const at = d.sentAt ?? row.sentAt ?? new Date();
      if (!Number.isFinite(at.getTime()) || at.getTime() > Date.now())
        throw new OpError("Use a valid time that has already passed.", 400);
      return {
        status: "SENT",
        sentAt: at,
        mirrorPending: true,
        deliveryFrom: row.deliveryFrom ?? row.mailbox?.email ?? null,
        approvedBy: row.approvedBy ?? ctx.actorId,
        approvedAt: row.approvedAt ?? new Date(),
        error: null,
      };
    }
  }
}
export async function decideOne(ctx: Reviewer, q: Request, d: Decision) {
  return commitReview(ctx, [q], async (tx, [row]) => {
    const patch = patchFor(row, ctx, d);
    const edited = await tx.outboundEmail.updateMany({
      where: {
        id: row.id,
        userId: ctx.userId,
        reviewRevision: q.revision,
        status: row.status,
        ...(["MAYBE_SENT", "FAILED"].includes(row.status) ? {} : { claimedAt: null }),
      },
      data: { ...patch, claimedAt: null, reviewRevision: { increment: 1 } },
    });
    if (edited.count !== 1) changed();
    // A decision against a sequence step must not leave a phantom ACTIVE
    // enrollment forever waiting on a draft which can never be dispatched.
    if (row.enrollmentId && (patch.status === "REJECTED" || patch.status === "CANCELLED")) {
      await tx.campaignEnrollment.updateMany({
        where: {
          id: row.enrollmentId,
          userId: ctx.userId,
          contactId: row.contactId,
          status: "ACTIVE",
          nextStep: row.step,
        },
        data: {
          status: "STOPPED",
          stopReason: d.action === "reject" ? "rejected" : "manual",
          nextDueAt: null,
        },
      });
    }
    await tx.salesMailDecision.create({ data: receipt(row, "human:" + ctx.actorId, d.action, patch.status) });
    return tx.outboundEmail.findFirstOrThrow({
      where: { id: row.id, userId: ctx.userId },
      include: reviewRelations,
    });
  });
}
