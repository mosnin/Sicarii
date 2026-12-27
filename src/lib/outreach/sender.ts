import {announceMail} from "@/lib/sales/live";
import {canStartOutreach,waitingForReplies} from "./inbox-readiness";
import { checkOutreach } from "@/lib/outreach-permissions";
import { OpError } from "@/lib/op-error";
// The send engine. Picks APPROVED emails that are due, claims each one
// atomically (so two workers can never send the same row), re-runs the gate,
// respects office hours, caps and warmup, picks the inbox, adds the footer and
// List-Unsubscribe, sends, and mirrors the result into the CRM.
//
// Exactly once: a row moves APPROVED -> SENDING only through a conditional
// update that must hit exactly one row. A send whose outcome is unknown
// (timeout after the request left) becomes MAYBE_SENT and is never retried.

import { prisma } from "@/lib/prisma";
import type { Contact, Mailbox, OutboundEmail, OutreachSettings } from "@/generated/prisma/client";
import { getOutreachSettings, updateOutreachSettings } from "@/lib/outreach/settings";
import { runGate } from "@/lib/outreach/gate";
import { isInsideWindow, isWindowExempt, nextOpening, resolveZone } from "@/lib/outreach/send-window";
import {startOfLocalDay} from "./send-window";
import { capacityFilter,countsTowardCap, globalRoomToday, inboxRoomToday, pickInbox } from "@/lib/outreach/warmup";
import { needsFooter, buildFooter, unsubscribeHeaders } from "@/lib/outreach/footer";
import { providerFor, MaybeSentError, MailAuthError } from "@/lib/outreach/providers";
import { recordAuthFailure, sentTodayByMailbox } from "@/lib/outreach/mailbox-operations";
import { emitEvent } from "@/lib/outreach/events";
import {requestedReply, restricted} from "./providers/agentmail-policy";

const STUCK_AFTER_MS = 15 * 60_000;
const BOUNCE_WINDOW_MS = 7 * 86_400_000;
const BOUNCE_MIN_SENDS = 10;

type ContactForSend = Pick<Contact, "id" | "email" | "emailStatus" | "timezone" | "location" | "status"> & {
  entity: { timezone: string | null; location: string | null } | null;
};
type RowForSend = OutboundEmail & { contact: ContactForSend };

const CONTACT_SELECT = {
  id: true,
  email: true,
  emailStatus: true,
  timezone: true,
  location: true,
  status: true,
  entity: { select: { timezone: true, location: true } },
} as const;

/* ------------------------------- the atomic claim ------------------------------- */

/** APPROVED + unclaimed -> SENDING. True only for the one worker that won. */
export async function claimRow(userId: string, id: string, now = new Date()): Promise<boolean> {
  const res = await prisma.outboundEmail.updateMany({
    where: { id, userId, status: "APPROVED", claimedAt: null },
    data: { status: "SENDING", claimedAt: now },
  });
  return res.count === 1;
}

/** Give the row back untouched (still APPROVED), optionally deferring it. */
export async function releaseRow(id: string, data: { notBefore?: Date | null; error?: string | null } = {}): Promise<void> {
  await prisma.outboundEmail.update({ where: { id }, data: { status: "APPROVED", claimedAt: null, sentAt:null, ...data } });
}

/** A worker that died mid-send leaves SENDING behind: that outcome is unknown. */
export async function recoverStuckSends(now = new Date()): Promise<number> {
  const res = await prisma.outboundEmail.updateMany({
    where: { status: "SENDING", claimedAt: { lt: new Date(now.getTime() - STUCK_AFTER_MS) } },
    data: { status: "MAYBE_SENT", sentAt: now, error: "The send stalled and its outcome is unknown. Check the Sent folder, then mark it sent or cancel." },
  });
  return res.count;
}

/* ------------------------------- bounce auto pause ------------------------------- */

export function bounceRateExceeded(sends: number, bounces: number, maxBounceRate: number): boolean {
  return sends >= BOUNCE_MIN_SENDS && bounces / sends > maxBounceRate;
}

/** Pause all sending when the last 7 days bounce too much. Returns true when paused. */
export async function checkBounceRate(userId: string, settings: OutreachSettings, now = new Date()): Promise<boolean> {
  if (settings.sendingPaused) return true;
  const since = new Date(now.getTime() - BOUNCE_WINDOW_MS);
  const [sends, bounces] = await Promise.all([
    prisma.outboundEmail.count({ where: { userId, status: "SENT", sentAt: { gte: since } } }),
    prisma.suppression.count({ where: { userId, reason: "bounce", createdAt: { gte: since }, undoneAt: null } }),
  ]);
  if (!bounceRateExceeded(sends, bounces, settings.maxBounceRate)) return false;
  const pct = Math.round((bounces / sends) * 1000) / 10;
  await updateOutreachSettings(userId, {
    sendingPaused: true,
    sendingPausedAt: now,
    sendingPausedReason: `Paused automatically: ${bounces} of ${sends} emails bounced in 7 days (${pct}%, limit ${Math.round(settings.maxBounceRate * 1000) / 10}%). Clean the list, then resume.`,
  });
  return true;
}

/* ----------------------------- mirror a sent email ----------------------------- */

export interface SentInfo {
  sentAt: Date;
  fromAddr: string;
  text: string;
  providerMessageId?: string | null;
  threadId?: string | null;
  mailboxId?: string | null;
}

/** Everything a sent email changes in the CRM: the email on the contact, an
 *  outreach activity, lastContactedAt (+ CONTACTED from NEW/ENRICHED), the
 *  sequence's next due date, and the email.sent webhook. Used by the engine
 *  and by "mark as sent" for a send made outside Scalar. */
export async function recordSent(
  userId: string,
  row: Pick<OutboundEmail, "id" | "contactId" | "campaignId" | "enrollmentId" | "kind" | "step" | "toAddr" | "subject" | "approvedBy">,
  contactStatus: string,
  info: SentInfo,
): Promise<void> {
  const advance = contactStatus === "NEW" || contactStatus === "ENRICHED";
  await prisma.$transaction([
    prisma.contactEmail.create({
      data: { contactId: row.contactId, direction: "OUTBOUND", fromAddr: info.fromAddr, toAddr: row.toAddr, subject: row.subject, body: info.text, sentAt: info.sentAt },
    }),
    prisma.activity.create({
      data: {
        userId,
        contactId: row.contactId,
        kind: "outreach",
        channel: "email",
        body: `Email sent: "${row.subject}"`,
        actorId: row.approvedBy ?? null,
        actorLabel: row.approvedBy === "autopilot" ? "autopilot" : row.approvedBy ? "approved in Outbox" : null,
      },
    }),
    prisma.contact.update({
      where: { id: row.contactId },
      data: { lastContactedAt: info.sentAt, ...(advance ? { status: "CONTACTED" as const } : {}) },
    }),
  ]);

  if (row.enrollmentId) await advanceEnrollment(userId, row.enrollmentId, row.step, info.sentAt);

  await emitEvent(userId, "email.sent", {
    outboundEmailId: row.id,
    contactId: row.contactId,
    campaignId: row.campaignId,
    kind: row.kind,
    step: row.step,
    to: row.toAddr,
    subject: row.subject,
    sentAt: info.sentAt.toISOString(),
    from: info.fromAddr,
  });
}

/** The sequence hook: after step N goes out, step N+1 is due followUpDays[N] days later. */
export function nextDueAfter(sentAt: Date, step: number, followUpDays: number[]): Date {
  const days = followUpDays[step] ?? followUpDays[followUpDays.length - 1] ?? 3;
  return new Date(sentAt.getTime() + Math.max(0, days) * 86_400_000);
}

async function advanceEnrollment(userId: string, enrollmentId: string, step: number, sentAt: Date): Promise<void> {
  const e = await prisma.campaignEnrollment.findUnique({
    where: { id: enrollmentId },
    include: { campaign: { select: { sequenceLength: true, followUpDays: true } } },
  });
  if (!e || e.userId !== userId || e.status !== "ACTIVE" || e.nextStep > step + 1) return;
  const settings = await getOutreachSettings(userId);
  const nextStep = step + 1;
  const done = nextStep >= e.campaign.sequenceLength || !settings.followUps;
  await prisma.campaignEnrollment.update({
    where: { id: enrollmentId },
    data: done
      ? { nextStep, nextDueAt: null, status: "COMPLETED" }
      : { nextStep, nextDueAt: nextDueAfter(sentAt, step, e.campaign.followUpDays.length ? e.campaign.followUpDays : settings.followUpDays) },
  });
}

/* --------------------------------- inbox choice --------------------------------- */

interface ThreadContext {
  mailboxId: string | null;
  threadId: string | null;
  inReplyTo: string | null;
}

async function threadContext(userId: string, row: OutboundEmail): Promise<ThreadContext> {
  if (row.kind === "REPLY" || row.kind === "LEAD_ANSWER") {
    if (row.inReplyTo) {
      const m = await prisma.mailMessage.findFirst({
        where: { userId, providerMessageId: row.inReplyTo },
        select: { mailboxId: true, threadId: true },
      });
      if (m) return { mailboxId: row.mailboxId ?? m.mailboxId, threadId: row.threadId ?? m.threadId, inReplyTo: row.inReplyTo };
    }
    return { mailboxId: row.mailboxId, threadId: row.threadId, inReplyTo: row.inReplyTo };
  }
  if (row.enrollmentId && row.step > 0) {
    const prev = await prisma.outboundEmail.findFirst({
      where: { userId, enrollmentId: row.enrollmentId, step: { lt: row.step }, status: "SENT" },
      orderBy: { step: "desc" },
      select: { mailboxId: true, threadId: true, providerMessageId: true },
    });
    if (prev) return { mailboxId: row.mailboxId ?? prev.mailboxId, threadId: row.threadId ?? prev.threadId, inReplyTo: row.inReplyTo ?? prev.providerMessageId };
  }
  return { mailboxId: row.mailboxId, threadId: row.threadId, inReplyTo: row.inReplyTo };
}

type InboxChoice = { mailbox: Mailbox; thread: ThreadContext } | { wait: string } | { policy: string };

async function chooseInbox(userId: string, row: OutboundEmail, settings: OutreachSettings, now: Date): Promise<InboxChoice> {
  const thread = await threadContext(userId, row);
  const counted = countsTowardCap(row.kind);
  const sent = counted ? await sentTodayByMailbox(userId, now) : new Map<string, number>();
  if (counted) {
    if(await waitingForReplies(prisma,userId))return {wait:"Wait for pending inbox pages and replies to finish processing."};
    let total = 0;
    for (const n of sent.values()) total += n;
    if (globalRoomToday(settings.maxDailySends, total) <= 0) return { wait: "Today's sending limit across all inboxes is reached." };
  }

  if (thread.mailboxId) {
    const box = await prisma.mailbox.findUnique({ where: { id: thread.mailboxId } });
    if (box && box.userId === userId) {
      if (box.status !== "ACTIVE") return { wait: `The inbox this thread lives in (${box.email}) is ${box.status.toLowerCase()}.` };
      if (box.provider==="AGENTMAIL" && !(await requestedReply(prisma,box,row))) return {policy:restricted};
      if (box.provider==="AGENTMAIL") {
        const used=await sentTodayByMailbox(userId,now);
        if (inboxRoomToday(box,used.get(box.id) ?? 0,now)<=0 ||
          globalRoomToday(settings.maxDailySends,Array.from(used.values()).reduce((a,b)=>a+b,0))<=0)
          return {wait:"The sender or workspace has reached today's limit."};
      }
      if (counted && !canStartOutreach(box,now))return {wait:"This inbox needs a recent completed read before sending."};
      if (counted && inboxRoomToday(box, sent.get(box.id) ?? 0, now) <= 0) return { wait: `${box.email} has reached today's limit.` };
      return { mailbox: box, thread };
    }
    return { policy:"The original inbox is unavailable. Review the conversation before choosing another sender." };
  }

  const active = await prisma.mailbox.findMany({ where: { userId, status: "ACTIVE" }, orderBy: { createdAt: "asc" } });
  if (!active.length) return { wait: "No active inbox is connected." };
  // Only the original sender of an inbound conversation can use AgentMail.
  const boxes=active.filter(b=>b.provider!=="AGENTMAIL");
  if (!boxes.length) return {policy:restricted};
  if (!counted) {
    const box = boxes.find((b) => b.campaignIds.length === 0 || (row.campaignId && b.campaignIds.includes(row.campaignId))) ?? boxes[0];
    return { mailbox: box, thread };
  }
  const ready = boxes.filter(b=>canStartOutreach(b,now));
  if(!ready.length)return {wait:"Complete an inbox sync before sending."};
  const pick = pickInbox(ready.map((b) => ({ ...b, sentToday: sent.get(b.id) ?? 0 })), row.campaignId, now);
  if (!pick) return { wait: "Every inbox allowed for this email has reached today's limit." };
  return { mailbox: boxes.find((b) => b.id === pick.id)!, thread };
}

// Different messages can win independent claims simultaneously. Reserve a slot
// under the workspace lock, then drop the lock before calling the provider.
export async function reserveSend(userId:string,row:Pick<RowForSend,"id"|"kind">,mailboxId:string,now:Date){
  return prisma.$transaction(async tx=>{
    const lock=await tx.$queryRaw<{id:string}[]>`SELECT id FROM outreach_settings WHERE "userId"=${userId} FOR UPDATE`;
    if(!lock.length) return false;
    const settings=await tx.outreachSettings.findUnique({where:{userId}});
    const box=await tx.mailbox.findFirst({where:{id:mailboxId,userId,status:"ACTIVE"}});
    if(!settings || settings.sendingPaused || !box || box.syncPendingSince || box.readFailures) return false;
    if(countsTowardCap(row.kind) && (!canStartOutreach(box,now) || await waitingForReplies(tx,userId)))return false;
    if(box.provider==="AGENTMAIL"){
      const send=await tx.outboundEmail.findFirst({where:{id:row.id,userId,kind:row.kind,claimedAt:now,status:"SENDING"}});
      if (!send || !(await requestedReply(tx,box,send))) return false;
    }
    if(box.provider==="AGENTMAIL" || countsTowardCap(row.kind)){
      const rows=await tx.outboundEmail.groupBy({by:["mailboxId"],where:{userId,...capacityFilter(),status:{in:["SENDING","SENT","MAYBE_SENT"]},sentAt:{gte:startOfLocalDay(now,settings.defaultTimezone)},id:{not:row.id}},_count:{_all:true}});
      const total=rows.reduce((n,t)=>n+t._count._all,0);
      const used=rows.find(r=>r.mailboxId===box.id)?._count._all??0;
      if(total>=settings.maxDailySends || inboxRoomToday(box,used,now)<=0) return false;
    }
    const res=await tx.outboundEmail.updateMany({where:{userId,id:row.id,status:"SENDING",claimedAt:now},data:{mailboxId,sentAt:now}});
    return res.count===1;
  });
}

/* ---------------------------------- one row ---------------------------------- */

export type RowOutcome = "sent" | "maybe_sent" | "failed" | "held" | "waiting" | "skipped";

/** Process one APPROVED row end to end. Safe to call concurrently: the claim decides. */
export async function sendOne(userId: string, rowId: string, settings: OutreachSettings, now = new Date()): Promise<{ outcome: RowOutcome; detail?: string }> {
  if (!(await claimRow(userId, rowId, now))) return { outcome: "skipped", detail: "claimed elsewhere" };

  const row = (await prisma.outboundEmail.findUnique({ where: { id: rowId }, include: { contact: { select: CONTACT_SELECT } } })) as RowForSend | null;
  if (!row || row.userId !== userId) return { outcome: "skipped", detail: "missing" };

  let attempted = false;
  let accepted = false;
  let recorded = false;
  try {
    // A follow-up waits for the step before it to have actually gone out.
    if (row.enrollmentId && row.step > 0) {
      const prev = await prisma.outboundEmail.findFirst({ where: { userId, enrollmentId: row.enrollmentId, step: row.step - 1, status: "SENT" }, select: { id: true } });
      if (!prev) {
        await releaseRow(row.id, { error: "Waiting for the previous step to be sent." });
        return { outcome: "waiting", detail: "previous step not sent" };
      }
    }

    const issues = await runGate(userId, row, row.contact, settings);
    if(needsFooter(row.kind) && (!settings.postalAddress?.trim() || !settings.optOutLine?.trim())){
      issues.push({code:"sender_details",message:"Configure a postal address and plain opt-out before sending."});
    }
    if (issues.length) {
      await prisma.outboundEmail.update({ where: { id: row.id }, data: { status: "HELD", claimedAt: null, holdReasons: issues as unknown as object } });
      return { outcome: "held", detail: issues.map((i) => i.code).join(",") };
    }

    if (!isWindowExempt(row.kind)) {
      const zone = resolveZone({
        contactTimezone: row.contact.timezone,
        entityTimezone: row.contact.entity?.timezone,
        contactLocation: row.contact.location,
        entityLocation: row.contact.entity?.location,
        defaultTimezone: settings.defaultTimezone,
      });
      if (!isInsideWindow(now, zone, settings)) {
        const opens = nextOpening(now, zone, settings);
        await releaseRow(row.id, { notBefore: opens ?? row.notBefore, error: opens ? null : "The send window never opens. Check office hours in settings." });
        return { outcome: "waiting", detail: `outside office hours in ${zone}` };
      }
    }

    const choice = await chooseInbox(userId, row, settings, now);
    if("policy" in choice){
      await prisma.outboundEmail.updateMany({
        where:{id:row.id,userId,status:"SENDING",claimedAt:now},
        data:{status:"HELD",claimedAt:null,holdReasons:[{code:"provider_policy",message:choice.policy}]},
      });
      return {outcome:"held",detail:choice.policy};
    }
    if ("wait" in choice) {
      await releaseRow(row.id, { error: choice.wait });
      return { outcome: "waiting", detail: choice.wait };
    }
    const { mailbox, thread } = choice;

    try {
      await checkOutreach(row.contactId);
    } catch (error) {
      if (!(error instanceof OpError)) throw error;
      await prisma.outboundEmail.update({ where: { id: row.id }, data: { status: "HELD", claimedAt: null, error: error.message } });
      return { outcome: "held", detail: error.message };
    }
    if(!await reserveSend(userId,row,mailbox.id,now)){
      await prisma.outboundEmail.updateMany({where:{id:row.id,userId,status:"SENDING",claimedAt:now},data:{status:"APPROVED",claimedAt:null,sentAt:null}});
      return {outcome:"waiting",detail:"Inbox readiness, sending limits or permissions changed."};
    }
    const text = row.body + buildFooter(row.kind, settings);
    try {
      attempted = true;
      const res = await providerFor(mailbox).send(mailbox, {
        outboundId: row.id,
        from: { email: mailbox.email, name: mailbox.displayName },
        to: row.toAddr,
        subject: row.subject,
        text,
        signatureHtml: settings.signatureHtml,
        inReplyTo: thread.inReplyTo,
        threadId: thread.threadId,
        headers: unsubscribeHeaders(row.kind, userId, row.toAddr, mailbox.email),
      });
      accepted = true;
      const sentAt = new Date();
      await prisma.outboundEmail.update({
        where: { id: row.id },
        data: { status: "SENT", sentAt, providerMessageId: res.providerMessageId, threadId: res.threadId ?? thread.threadId, mailboxId: mailbox.id, inReplyTo: thread.inReplyTo, error: null },
      });
      recorded = true;
      await announceMail(userId);
      await recordSent(userId, row, row.contact.status, { sentAt, fromAddr: mailbox.email, text, providerMessageId: res.providerMessageId, threadId: res.threadId, mailboxId: mailbox.id });
      return { outcome: "sent" };
    } catch (e) {
      if (recorded) {
        console.error("Scalar sent message needs CRM reconciliation", row.id);
        return { outcome: "sent", detail: "CRM reconciliation needed" };
      }
      if (accepted) e = new MaybeSentError("Provider accepted the message. Reconcile the receipt before any retry.");
      if (e instanceof MaybeSentError) {
        await prisma.outboundEmail.update({ where: { id: row.id }, data: { status: "MAYBE_SENT", sentAt: new Date(), mailboxId: mailbox.id, error: e.message } });
        await announceMail(userId);
        return { outcome: "maybe_sent", detail: e.message };
      }
      if (e instanceof OpError && mailbox.provider==="AGENTMAIL") {
        await prisma.outboundEmail.updateMany({
          where:{id:row.id,userId,status:"SENDING",claimedAt:now},
          data:{status:"HELD",claimedAt:null,sentAt:null,holdReasons:[{code:"provider_policy",message:e.message}]},
        });
        return {outcome:"held",detail:e.message};
      }
      if (e instanceof MailAuthError) await recordAuthFailure(mailbox.id, e.message);
      const message = (e as Error).message?.slice(0, 1000) ?? "Send failed";
      await prisma.outboundEmail.update({ where: { id: row.id }, data: { status: "FAILED", sentAt:null, mailboxId: mailbox.id, error: message } });
      return { outcome: "failed", detail: message };
    }
  } catch (e) {
    if (attempted) return { outcome: "maybe_sent", detail: "Recovery required" };
    // Anything before the provider call: nothing left, so hand the row back.
    await releaseRow(row.id, { error: `Not sent yet: ${(e as Error).message}`.slice(0, 1000) }).catch(() => null);
    return { outcome: "waiting", detail: (e as Error).message };
  }
}

/* --------------------------------- the drain --------------------------------- */

export interface DrainSummary {
  tenants: number;
  pausedTenants: number;
  recovered: number;
  outcomes: Record<RowOutcome, number>;
}

/** One pass over every tenant with due APPROVED emails. */
export async function sendDue(opts: { now?: Date; tenantLimit?: number; perTenant?: number; userId?: string } = {}): Promise<DrainSummary> {
  const now = opts.now ?? new Date();
  const outcomes: Record<RowOutcome, number> = { sent: 0, maybe_sent: 0, failed: 0, held: 0, waiting: 0, skipped: 0 };
  const recovered = await recoverStuckSends(now);
  const due = { status: "APPROVED" as const, claimedAt: null, OR: [{ notBefore: null }, { notBefore: { lte: now } }] };

  const tenants = await prisma.outboundEmail.findMany({
    where: { ...due, ...(opts.userId ? { userId: opts.userId } : {}) },
    select: { userId: true },
    distinct: ["userId"],
    take: opts.tenantLimit ?? 100,
  });

  let pausedTenants = 0;
  for (const { userId } of tenants) {
    const settings = await getOutreachSettings(userId);
    if (settings.sendingPaused || (await checkBounceRate(userId, settings, now))) {
      pausedTenants++;
      continue;
    }
    const rows = await prisma.outboundEmail.findMany({
      where: { userId, ...due },
      orderBy: [{ notBefore: "asc" }, { createdAt: "asc" }],
      take: opts.perTenant ?? 20,
      select: { id: true },
    });
    for (const r of rows) {
      const res = await sendOne(userId, r.id, settings, now);
      outcomes[res.outcome]++;
    }
  }
  return { tenants: tenants.length, pausedTenants, recovered, outcomes };
}
