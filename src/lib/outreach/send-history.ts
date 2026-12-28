import { prisma } from "@/lib/prisma";
import { rowTurns } from "./row-turns";
import { bounded } from "./rotation";
import { queueEvent } from "./events";
import { announceMail } from "@/lib/sales/live";

export function nextDueAfter(sentAt: Date, step: number, followUpDays: number[]) {
  const days = followUpDays[step] ?? followUpDays[followUpDays.length - 1] ?? 3;
  return new Date(sentAt.getTime() + Math.max(1, days) * 86_400_000);
}

// Mark only new deliveries for projection. Historical rows predate this
// transaction and must never be swept or send a second webhook. A rollback
// leaves the same durable work item for the next pass, without provider I/O.
export async function mirrorSent(userId: string, id: string) {
  const done = await prisma.$transaction(async (tx) => {
    const claim = await tx.outboundEmail.updateMany({
      where: { id, userId, status: "SENT", sentAt: { not: null }, mirrorPending: true, mirroredAt: null },
      data: { mirrorPending: false, mirroredAt: new Date() },
    });
    if (!claim.count)
      return !!(await tx.outboundEmail.findFirst({
        where: { id, userId, status: "SENT", mirroredAt: { not: null } },
        select: { id: true },
      }));
    const r = await tx.outboundEmail.findFirstOrThrow({
      where: { id, userId, status: "SENT" },
      include: {
        contact: { select: { id: true, userId: true } },
        enrollment: {
          select: {
            userId: true,
            contactId: true,
            campaignId: true,
            campaign: { select: { userId: true, sequenceLength: true, followUpDays: true } },
          },
        },
      },
    });
    if (r.contact.userId !== userId || !r.sentAt) throw new Error("Delivery record mismatch.");
    const { contactId, sentAt, approvedBy } = r;
    const from = r.deliveryFrom ?? "";
    await tx.contactEmail.create({
      data: {
        contactId,
        direction: "OUTBOUND",
        fromAddr: from,
        toAddr: r.toAddr,
        subject: r.subject,
        body: r.body + (r.deliveryFooter ?? ""),
        sentAt,
      },
    });
    await tx.activity.create({
      data: {
        userId,
        contactId,
        kind: "outreach",
        channel: "email",
        body: "Email sent: " + r.subject,
        actorId: approvedBy,
        actorLabel: approvedBy === "autopilot" ? "autopilot" : approvedBy ? "approved in Outbox" : null,
      },
    });
    // A delayed event may not move a newer stage or contact time backwards.
    await tx.contact.updateMany({
      where: { id: contactId, userId, OR: [{ lastContactedAt: null }, { lastContactedAt: { lt: sentAt } }] },
      data: { lastContactedAt: sentAt },
    });
    await tx.contact.updateMany({
      where: { id: contactId, userId, status: { in: ["NEW", "ENRICHED"] }, lastContactedAt: sentAt },
      data: { status: "CONTACTED" },
    });
    // An answer resolves only its linked lead or message. Never clear the
    // review flag on newer replies, another thread or a different mailbox.
    if (r.leadId) {
      const lead = await tx.inboundLead.findFirst({
        where: { id: r.leadId, userId, contactId, email: { equals: r.toAddr, mode: "insensitive" } },
        select: { id: true, sourceMessageId: true },
      });
      if (lead) {
        await tx.inboundLead.updateMany({
          where: { id: lead.id, userId, contactId, status: "new" },
          data: { status: "answered" },
        });
        if (lead.sourceMessageId && r.mailboxId)
          await tx.mailMessage.updateMany({
            where: {
              id: lead.sourceMessageId,
              mailboxId: r.mailboxId,
              userId,
              direction: "INBOUND",
              intent: "form_lead",
            },
            data: { needsHuman: false },
          });
      }
    }
    if (r.kind === "REPLY" && r.mailboxId && r.inReplyTo)
      await tx.mailMessage.updateMany({
        where: {
          userId,
          mailboxId: r.mailboxId,
          contactId,
          providerMessageId: r.inReplyTo,
          direction: "INBOUND",
          fromAddr: { equals: r.toAddr, mode: "insensitive" },
        },
        data: { needsHuman: false },
      });
    const e = r.enrollment;
    if (
      r.enrollmentId &&
      e &&
      e.userId === userId &&
      e.contactId === contactId &&
      e.campaignId === r.campaignId &&
      e.campaign.userId === userId
    ) {
      const s = await tx.outreachSettings.findUniqueOrThrow({
        where: { userId },
        select: { followUps: true, followUpDays: true },
      });
      const nextStep = r.step + 1,
        done = nextStep >= e.campaign.sequenceLength || !s.followUps;
      const nextDueAt = done
        ? null
        : nextDueAfter(
            sentAt,
            r.step,
            e.campaign.followUpDays.length ? e.campaign.followUpDays : s.followUpDays,
          );
      await tx.campaignEnrollment.updateMany({
        where: { id: r.enrollmentId, userId, contactId, status: "ACTIVE", nextStep: r.step },
        data: { nextStep, nextDueAt, ...(done ? { status: "COMPLETED" as const } : {}) },
      });
    }
    await queueEvent(tx, userId, "email.sent", {
      outboundEmailId: id,
      contactId,
      campaignId: r.campaignId,
      kind: r.kind,
      step: r.step,
      to: r.toAddr,
      subject: r.subject,
      sentAt: sentAt.toISOString(),
      from,
    });
    return true;
  });
  if (done) await announceMail(userId);
  return done;
}

export async function reconcileSent(userId?: string, limit = 50) {
  const capacity = bounded(limit, 50, 500);
  let checked = 0;
  let written = 0;
  let errors = 0;
  let interrupted = false;
  async function visit(owner: string, id: string) {
    checked++;
    try {
      if (await mirrorSent(owner, id)) written++;
    } catch {
      // Retry at the back of this workspace's queue. Leave the sent
      // result and provider timestamp untouched.
      await prisma.outboundEmail.updateMany({
        where: { id, userId: owner, status: "SENT", mirrorPending: true },
        data: { updatedAt: new Date() },
      });
      errors++;
    }
  }
  if (userId === undefined) {
    const result = await rowTurns({
      queue: "history",
      now: new Date(),
      limit: capacity,
      perTenant: capacity,
      end: performance.now() + 15000,
      visit,
    });
    errors += result.errors;
    interrupted = result.interrupted;
  } else if (userId && capacity) {
    const rows = await prisma.outboundEmail.findMany({
      where: { mirrorPending: true, mirroredAt: null, status: "SENT", userId },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: capacity,
      select: { id: true },
    });
    for (const row of rows) await visit(userId, row.id);
  }
  if (errors) console.error(JSON.stringify({ event: "sales.history.deferred", errors }));
  return { checked, written, errors, interrupted };
}
