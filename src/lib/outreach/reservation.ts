import type { Mailbox, OutboundEmail, OutreachSettings, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { inferRecipientCountry } from "@/lib/prospecting/compliance";
import { isFreemail, lookupVerdict } from "@/lib/prospecting/compliance-rules";
import { gateEmail } from "./gate";
import { emailDomain, normalizeEmail } from "./suppression";
import { canStartOutreach, waitingForReplies } from "./inbox-readiness";
import { buildFooter, needsFooter } from "./footer";
import { requestedReply } from "./providers/agentmail-policy";
import { isInsideWindow, isWindowExempt, resolveZone, startOfLocalDay } from "./send-window";
import { capacityFilter, countsTowardCap, inboxRoomToday } from "./warmup";
import { candidates, matchesLead } from "./lead-intake";
import { dispatchEvidence } from "./copy-check";
import { stamp } from "./review-proof";
import { historyBlock } from "@/lib/outreach-permissions";
import { autopilotReview, reviewCorpus } from "./autopilot-review";

type Tx = Prisma.TransactionClient;
type Row = Pick<
  OutboundEmail,
  | "id"
  | "kind"
  | "contactId"
  | "reviewRevision"
  | "approvalStamp"
  | "mailboxId"
  | "inReplyTo"
  | "threadId"
  | "toAddr"
  | "subject"
  | "body"
  | "campaignId"
  | "enrollmentId"
  | "step"
>;
const verified = [
  "contactId",
  "reviewRevision",
  "approvalStamp",
  "mailboxId",
  "inReplyTo",
  "threadId",
  "toAddr",
  "subject",
  "body",
  "campaignId",
  "enrollmentId",
  "step",
] as const;
type Result =
  | { state: "reserved"; settings: OutreachSettings; mailbox: Mailbox; reservedAt: Date }
  | { state: "wait"; code: string }
  | { state: "hold"; code: string };
const wait = (code: string): Result => ({ state: "wait", code });
const hold = (code: string): Result => ({ state: "hold", code });
const duplicate = ["SENDING", "SENT", "MAYBE_SENT"] as const;

async function responseAllowed(tx: Tx, row: OutboundEmail, box: Mailbox, now: Date) {
  const { userId, contactId, id } = row;
  if (box.provider === "AGENTMAIL") return requestedReply(tx, box, row);
  if (row.leadId || row.kind === "LEAD_ANSWER") {
    if (!row.leadId) return false;
    await tx.$executeRaw`SELECT id FROM inbound_leads WHERE id=${row.leadId} AND "userId"=${userId} FOR SHARE`;
    const lead = await tx.inboundLead.findFirst({
      where: { id: row.leadId, userId, contactId, status: "new" },
    });
    if (!lead?.email || normalizeEmail(lead.email) !== normalizeEmail(row.toAddr)) return false;
    const rows = await candidates(tx, userId, lead.email);
    if (rows.length !== 1 || rows[0].id !== contactId || !matchesLead(rows[0], lead)) return false;
    if (
      await tx.outboundEmail.findFirst({
        where: {
          id: { not: id },
          userId,
          leadId: lead.id,
          status: { in: [...duplicate] },
          sentAt: { not: null },
        },
        select: { id: true },
      })
    )
      return false;
    if (row.kind === "MANUAL") return !lead.sourceMessageId && lead.formTool === "manual";
    if (
      row.kind !== "LEAD_ANSWER" ||
      row.mailboxId !== box.id ||
      !lead.sourceMessageId ||
      lead.formTool === "manual"
    )
      return false;
    const source = await tx.mailMessage.findFirst({
      where: {
        id: lead.sourceMessageId,
        userId,
        mailboxId: box.id,
        direction: "INBOUND",
        intent: "form_lead",
        optOutRule: null,
        conversationState: { not: "closed" },
        receivedAt: { lte: now },
      },
      select: { senderDomainVerified: true },
    });
    return !!source && source.senderDomainVerified !== false;
  }
  if (row.kind !== "REPLY") return true;
  if (!row.inReplyTo || row.mailboxId !== box.id) return false;
  const msg = await tx.mailMessage.findFirst({
    where: {
      userId,
      contactId,
      direction: "INBOUND",
      mailboxId: box.id,
      providerMessageId: row.inReplyTo,
      receivedAt: { lte: now },
      optOutRule: null,
      conversationState: { not: "closed" },
    },
    select: { fromAddr: true, toAddr: true, threadId: true, intent: true, senderDomainVerified: true },
  });
  if (
    !msg ||
    msg.senderDomainVerified === false ||
    normalizeEmail(msg.fromAddr) !== normalizeEmail(row.toAddr) ||
    (msg.toAddr && normalizeEmail(msg.toAddr) !== normalizeEmail(box.email)) ||
    !["accepted_offer", "interested", "question", "other", "escalate", "objection"].includes(
      msg.intent ?? "",
    ) ||
    (row.threadId && row.threadId !== msg.threadId)
  )
    return false;
  return !(await tx.outboundEmail.findFirst({
    where: {
      id: { not: id },
      userId,
      mailboxId: box.id,
      contactId,
      inReplyTo: row.inReplyTo,
      kind: "REPLY",
      status: { in: [...duplicate] },
      sentAt: { not: null },
    },
    select: { id: true },
  }));
}

async function validApproval(tx: Tx, row: OutboundEmail, s: OutreachSettings, box: Mailbox) {
  if (!row.approvedAt || !row.approvedBy || !row.approvalStamp || !row.reviewRevision) return false;
  const auto = row.approvedBy === "autopilot";
  const person = auto ? s.autopilotBy : row.approvedBy;
  if (!person) return false;
  const member = await tx.teamMember.findUnique({
    where: { workspaceId_userId: { workspaceId: row.userId, userId: person } },
    select: { role: true },
  });
  if (!member) return false;
  if (!auto) return true;
  if (
    !s.autopilot ||
    !s.agentAccessEnabled ||
    !s.autopilotSince ||
    member.role !== "admin" ||
    s.autopilotSince > row.approvedAt ||
    (!s.autopilotIncludeWaiting && row.createdAt <= s.autopilotSince) ||
    !["COLD", "FOLLOW_UP", "BREAKUP"].includes(row.kind)
  )
    return false;
  return (
    autopilotReview({
      subject: row.subject,
      body: row.body,
      senderEmail: box.email,
      allowedLinkDomains: s.allowedLinkDomains,
      allowedPhones: s.allowedPhones,
      corpus: reviewCorpus(),
    }).length === 0
  );
}

// Serialize capacity decisions per workspace. A prior commit (revocation,
// contact correction, pause, new suppression or reply) wins over a stale
// sender. This transaction is the last decision before provider I/O.
export async function attemptReservation(
  userId: string,
  expected: Row,
  mailboxId: string,
  now: Date,
  freshClock = false,
): Promise<Result> {
  return prisma.$transaction((tx) => reserveInTransaction(tx, userId, expected, mailboxId, now, freshClock));
}

// The signed Gmail handoff and the normal worker use the same final
// reservation. All postconditions must commit with the human decision.
export async function reserveInTransaction(
  tx: Tx,
  userId: string,
  expected: Row,
  mailboxId: string,
  claimedAt: Date,
  freshClock = false,
): Promise<Result> {
  const [binding] = await tx.$queryRaw<{ issuer: string; endedAt: Date | null }[]>`
      SELECT issuer,"endedAt" FROM admetos_workspaces WHERE "workspaceId"=${userId} FOR SHARE`;
  if (
    !binding ||
    binding.endedAt ||
    binding.issuer !== process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "")
  )
    return hold("workspace");
  await tx.$executeRaw`SELECT id FROM outreach_settings WHERE "userId"=${userId} FOR UPDATE`;
  // A claim can span contact checks and contention for the last slot.
  // Re-read the clock under the capacity lock for a live provider call.
  const now = freshClock
    ? (await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp()::timestamp(3) AS now`)[0].now
    : claimedAt;
  const s = await tx.outreachSettings.findUnique({ where: { userId } });
  if (!s || s.sendingPaused) return wait("paused");
  const box = await tx.mailbox.findFirst({ where: { id: mailboxId, userId, status: "ACTIVE" } });
  if (!box || box.syncPendingSince || box.readFailures) return wait("inbox");
  // Read the claim, current recipient and active sequence together.
  const row = await tx.outboundEmail.findFirst({
    where: {
      userId,
      id: expected.id,
      kind: expected.kind,
      status: "SENDING",
      claimedAt,
      sentAt: null,
    },
    include: {
      campaign: { select: { status: true, userId: true } },
      enrollment: {
        select: { userId: true, contactId: true, campaignId: true, status: true, nextStep: true },
      },
      contact: {
        select: {
          userId: true,
          email: true,
          emailStatus: true,
          timezone: true,
          location: true,
          entity: { select: { userId: true, location: true, timezone: true } },
        },
      },
    },
  });
  if (!row) return wait("claim");
  if (verified.some((key) => row[key] !== expected[key])) return hold("approval");
  if (row.notBefore && row.notBefore > now) return wait("deferred");
  const c = row.contact;
  if (c.userId !== userId || (c.entity && c.entity.userId !== userId)) return hold("contact");
  if (row.mailboxId && row.mailboxId !== box.id) return hold("sender");
  if (!(await validApproval(tx, row, s, box))) return hold("approval");
  if (row.campaignId) {
    if (!row.campaign || row.campaign.userId !== userId || row.campaign.status === "ARCHIVED")
      return hold("campaign");
    if (row.campaign.status !== "ACTIVE") return wait("campaign");
  }
  const e = row.enrollment;
  if (
    row.enrollmentId &&
    (!e ||
      e.userId !== userId ||
      e.contactId !== row.contactId ||
      e.campaignId !== row.campaignId ||
      e.status !== "ACTIVE" ||
      e.nextStep !== row.step)
  )
    return hold("sequence");
  if (row.step > 0 && (!s.followUps || !row.enrollmentId)) return hold("follow_ups");
  const counted = countsTowardCap(row.kind);
  if (counted) {
    if (box.campaignIds.length && (!row.campaignId || !box.campaignIds.includes(row.campaignId)))
      return hold("mailbox_scope");
    if (!canStartOutreach(box, now) || (await waitingForReplies(tx, userId))) return wait("reading");
  }
  if (!isWindowExempt(row.kind)) {
    const zone = resolveZone({
      contactTimezone: c.timezone,
      entityTimezone: c.entity?.timezone,
      contactLocation: c.location,
      entityLocation: c.entity?.location,
      defaultTimezone: s.defaultTimezone,
    });
    if (!isInsideWindow(now, zone, s)) return wait("office_hours");
  }
  const address = normalizeEmail(row.toAddr);
  const domain = emailDomain(address);
  if (!domain || normalizeEmail(box.email) === address) return hold("contact");
  if (needsFooter(row.kind)) {
    if (!s.postalAddress?.trim() || !s.optOutLine?.trim()) return hold("footer");
    const { country } = inferRecipientCountry({
      contactLocation: c.location,
      entityLocation: c.entity?.location,
      email: c.email,
    });
    const policy = lookupVerdict({
      senderCountry: s.senderCountry.toUpperCase(),
      recipientCountry: country,
      individual: isFreemail(domain),
    });
    if (policy.verdict !== "ok_to_email") return hold("compliance");
  }
  if (!(await responseAllowed(tx, row, box, now))) return hold("response");
  if (box.provider === "AGENTMAIL" || counted) {
    const usage = await tx.outboundEmail.groupBy({
      by: ["mailboxId"],
      where: {
        userId,
        ...capacityFilter(),
        status: { in: [...duplicate] },
        sentAt: { gte: startOfLocalDay(now, s.defaultTimezone) },
        id: { not: row.id },
      },
      _count: { _all: true },
    });
    const total = usage.reduce((n, t) => n + t._count._all, 0);
    const used = usage.find((r) => r.mailboxId === box.id)?._count._all ?? 0;
    if (total >= s.maxDailySends || inboxRoomToday(box, used, now) <= 0) return wait("capacity");
  }
  const denied = await tx.suppression.findFirst({
    where: {
      userId,
      undoneAt: null,
      OR: [
        { kind: "EMAIL", value: address },
        ...(domain ? [{ kind: "DOMAIN" as const, value: domain }] : []),
      ],
    },
    select: { id: true },
  });
  if (gateEmail({ ...row, contact: c, sendToRisky: s.sendToRisky, suppressed: !!denied }).length)
    return hold(denied ? "suppressed" : "gate");
  if (await historyBlock(tx, userId, row.contactId)) return hold("history");
  const checked = await dispatchEvidence(tx, userId, row);
  if (!checked.evidence || checked.evidence.state === "needs_proof") return hold("evidence");
  if (
    !row.approvedBy ||
    !row.approvedAt ||
    row.approvalStamp !== stamp(checked, s, row.approvedBy, row.approvedAt, row.reviewRevision, box)
  )
    return hold("approval");
  const res = await tx.outboundEmail.updateMany({
    where: {
      userId,
      id: row.id,
      status: "SENDING",
      claimedAt,
      sentAt: null,
      approvalStamp: row.approvalStamp,
      reviewRevision: row.reviewRevision,
    },
    data: { mailboxId, sentAt: now, deliveryFrom: box.email, deliveryFooter: buildFooter(row.kind, s) },
  });
  return res.count === 1 ? { state: "reserved", settings: s, mailbox: box, reservedAt: now } : wait("claim");
}

export async function reserveSend(userId: string, row: Row, mailboxId: string, now: Date) {
  return (await attemptReservation(userId, row, mailboxId, now)).state === "reserved";
}
