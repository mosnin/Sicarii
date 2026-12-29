import { bounded, claimExpiryMs, deliveryPriority, dueDelivery, waves, pruneMailWaves } from "./rotation";
import { laneLimits, type DeliveryLane } from "./partitions";
import { rowTurns } from "./row-turns";
import { observedBatch } from "@/lib/admetos/observability";
import { announceMail } from "@/lib/sales/live";
import { canStartOutreach, waitingForReplies } from "./inbox-readiness";
import { checkOutreach } from "@/lib/outreach-permissions";
import { OpError } from "@/lib/op-error";
// The send engine. Picks APPROVED emails that are due, claims each one
// atomically (so two workers can never send the same row), re-runs the gate,
// respects office hours, caps and warmup, picks the inbox, adds the footer and
// List-Unsubscribe, sends, and mirrors the result into the CRM.
//
// A row moves APPROVED -> SENDING only through a conditional
// update that must hit exactly one row. A send whose outcome is unknown
// (timeout after the request left) becomes MAYBE_SENT and is never retried.

import { prisma } from "@/lib/prisma";
import type { Prisma, Contact, Mailbox, OutboundEmail, OutreachSettings } from "@/generated/prisma/client";
import { getOutreachSettings, updateOutreachSettings } from "@/lib/outreach/settings";
import { runGate } from "@/lib/outreach/gate";
import { isInsideWindow, isWindowExempt, nextOpening, resolveZone } from "@/lib/outreach/send-window";
import { mirrorSent, reconcileSent } from "./send-history";
import { countsTowardCap, globalRoomToday, inboxRoomToday, pickInbox } from "@/lib/outreach/warmup";
import { needsFooter, buildFooter, unsubscribeHeaders } from "@/lib/outreach/footer";
import { providerFor, MaybeSentError, MailAuthError } from "@/lib/outreach/providers";
import { recordAuthFailure, sentTodayByMailbox } from "@/lib/outreach/mailbox-operations";
import { attemptReservation } from "./reservation";
import { requestedReply, restricted } from "./providers/agentmail-policy";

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
    where: { id, userId, status: "APPROVED", claimedAt: null, sentAt: null },
    data: { status: "SENDING", claimedAt: now, lastAttemptAt: now },
  });
  return res.count === 1;
}

// A new worker stamps lastAttemptAt when it claims. Without a provider
// reservation it can safely return to the queue. Never make that assumption
// for a legacy claim or one that could have reached an external provider.
export async function recoverStuckSends(now = new Date(), userId?: string): Promise<number> {
  const report = await recoverClaims(now, userId);
  return report.returned + report.uncertain;
}

async function recoverClaims(now: Date, userId?: string) {
  let returned = 0;
  let uncertain = 0;
  if (userId !== undefined) {
    if (userId) ({ returned, uncertain } = await recoverOwner(now, userId));
    return { returned, uncertain, errors: 0, interrupted: false };
  }
  const result = await waves(
    "claim",
    100,
    now,
    async (owner) => {
      const counts = await recoverOwner(now, owner);
      returned += counts.returned;
      uncertain += counts.uncertain;
    },
    performance.now() + 10000,
  );
  if (result.errors)
    console.error(JSON.stringify({ event: "sales.recovery.deferred", errors: result.errors }));
  return { returned, uncertain, errors: result.errors, interrupted: result.interrupted };
}

async function recoverOwner(now: Date, userId: string) {
  const before = new Date(+now - claimExpiryMs);
  const scope = {
    userId,
    status: "SENDING" as const,
    OR: [{ claimedAt: { lt: before } }, { claimedAt: null, updatedAt: { lt: before } }],
  };
  const problem = "The outcome is unknown. Check the Sent folder before resolving this email.";
  const [early, late, legacy] = await prisma.$transaction([
    prisma.outboundEmail.updateMany({
      where: { ...scope, lastAttemptAt: { equals: prisma.outboundEmail.fields.claimedAt }, sentAt: null },
      data: {
        status: "APPROVED",
        claimedAt: null,
        error: "Checks stopped before delivery. Waiting for fresh checks.",
      },
    }),
    prisma.outboundEmail.updateMany({
      where: { ...scope, sentAt: { not: null } },
      data: { status: "MAYBE_SENT", claimedAt: null, error: problem },
    }),
    prisma.outboundEmail.updateMany({
      // Any remaining stale claim has no matching attempt timestamp. A worker
      // from a previous release may have claimed a previously deferred row.
      where: { ...scope, sentAt: null },
      data: { status: "MAYBE_SENT", claimedAt: null, sentAt: now, error: problem },
    }),
  ]);
  return { returned: early.count, uncertain: late.count + legacy.count };
}

/* ------------------------------- bounce auto pause ------------------------------- */

export function bounceRateExceeded(sends: number, bounces: number, maxBounceRate: number): boolean {
  return sends >= BOUNCE_MIN_SENDS && bounces / sends > maxBounceRate;
}

/** Pause all sending when the last 7 days bounce too much. Returns true when paused. */
export async function checkBounceRate(
  userId: string,
  settings: OutreachSettings,
  now = new Date(),
): Promise<boolean> {
  if (settings.sendingPaused) return true;
  const since = new Date(now.getTime() - BOUNCE_WINDOW_MS);
  const [sends, bounces] = await Promise.all([
    prisma.outboundEmail.count({ where: { userId, status: "SENT", sentAt: { gte: since } } }),
    prisma.suppression.count({
      where: { userId, reason: "bounce", createdAt: { gte: since }, undoneAt: null },
    }),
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

export { nextDueAfter } from "./send-history";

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
      if (m)
        return {
          mailboxId: row.mailboxId ?? m.mailboxId,
          threadId: row.threadId ?? m.threadId,
          inReplyTo: row.inReplyTo,
        };
    }
    return { mailboxId: row.mailboxId, threadId: row.threadId, inReplyTo: row.inReplyTo };
  }
  if (row.enrollmentId && row.step > 0) {
    const prev = await prisma.outboundEmail.findFirst({
      where: { userId, enrollmentId: row.enrollmentId, step: { lt: row.step }, status: "SENT" },
      orderBy: { step: "desc" },
      select: { mailboxId: true, threadId: true, providerMessageId: true },
    });
    if (prev)
      return {
        mailboxId: row.mailboxId ?? prev.mailboxId,
        threadId: row.threadId ?? prev.threadId,
        inReplyTo: row.inReplyTo ?? prev.providerMessageId,
      };
  }
  return { mailboxId: row.mailboxId, threadId: row.threadId, inReplyTo: row.inReplyTo };
}

type InboxChoice = { mailbox: Mailbox; thread: ThreadContext } | { wait: string } | { policy: string };

async function chooseInbox(
  userId: string,
  row: OutboundEmail,
  settings: OutreachSettings,
  now: Date,
): Promise<InboxChoice> {
  const thread = await threadContext(userId, row);
  const counted = countsTowardCap(row.kind);
  const sent = counted ? await sentTodayByMailbox(userId, now) : new Map<string, number>();
  if (counted) {
    if (await waitingForReplies(prisma, userId))
      return { wait: "Wait for pending inbox pages and replies to finish processing." };
    let total = 0;
    for (const n of sent.values()) total += n;
    if (globalRoomToday(settings.maxDailySends, total) <= 0)
      return { wait: "Today's sending limit across all inboxes is reached." };
  }

  if (thread.mailboxId) {
    const box = await prisma.mailbox.findUnique({ where: { id: thread.mailboxId } });
    if (box && box.userId === userId) {
      if (box.status !== "ACTIVE")
        return { wait: `The inbox this thread lives in (${box.email}) is ${box.status.toLowerCase()}.` };
      if (box.provider === "AGENTMAIL" && !(await requestedReply(prisma, box, row)))
        return { policy: restricted };
      if (box.provider === "AGENTMAIL") {
        const used = await sentTodayByMailbox(userId, now);
        if (
          inboxRoomToday(box, used.get(box.id) ?? 0, now) <= 0 ||
          globalRoomToday(
            settings.maxDailySends,
            Array.from(used.values()).reduce((a, b) => a + b, 0),
          ) <= 0
        )
          return { wait: "The sender or workspace has reached today's limit." };
      }
      if (counted && !canStartOutreach(box, now))
        return { wait: "This inbox needs a recent completed read before sending." };
      if (counted && inboxRoomToday(box, sent.get(box.id) ?? 0, now) <= 0)
        return { wait: `${box.email} has reached today's limit.` };
      return { mailbox: box, thread };
    }
    return {
      policy: "The original inbox is unavailable. Review the conversation before choosing another sender.",
    };
  }

  const active = await prisma.mailbox.findMany({
    where: { userId, status: "ACTIVE" },
    orderBy: { createdAt: "asc" },
  });
  if (!active.length) return { wait: "No active inbox is connected." };
  // Only the original sender of an inbound conversation can use AgentMail.
  const boxes = active.filter((b) => b.provider !== "AGENTMAIL");
  if (!boxes.length) return { policy: restricted };
  if (!counted) {
    const box =
      boxes.find(
        (b) => b.campaignIds.length === 0 || (row.campaignId && b.campaignIds.includes(row.campaignId)),
      ) ?? boxes[0];
    return { mailbox: box, thread };
  }
  const ready = boxes.filter((b) => canStartOutreach(b, now));
  if (!ready.length) return { wait: "Complete an inbox sync before sending." };
  const pick = pickInbox(
    ready.map((b) => ({ ...b, sentToday: sent.get(b.id) ?? 0 })),
    row.campaignId,
    now,
  );
  if (!pick) return { wait: "Every inbox allowed for this email has reached today's limit." };
  return { mailbox: boxes.find((b) => b.id === pick.id)!, thread };
}

export { reserveSend } from "./reservation";

/* ---------------------------------- one row ---------------------------------- */

export type RowOutcome = "sent" | "maybe_sent" | "failed" | "held" | "waiting" | "skipped";

function holdMessage(code: string) {
  const reasons: Record<string, string> = {
    approval: "The approval or sending policy changed. Review this message again.",
    workspace: "The Admetos connection has changed. Check workspace access.",
    sender: "The selected sender changed. Review the inbox.",
    mailbox_scope: "This inbox cannot send for the current campaign.",
    response: "No eligible unanswered request matches this message.",
    sequence: "The enrollment stopped or moved to another step.",
    follow_ups: "Check the follow-up policy and enrollment.",
    suppressed: "The recipient or domain is suppressed.",
    evidence: "A statement no longer has current support. Review the draft and sources.",
    history: "Check recent replies and contact permissions before sending.",
    campaign: "The campaign is unavailable or archived.",
    contact: "The recipient is no longer available in this workspace.",
    compliance: "Current eligibility could not be confirmed.",
    footer: "Configure a postal address and opt-out line.",
  };
  return reasons[code] ?? "Sending conditions changed. Review the draft and recipient.";
}

/** Process one APPROVED row end to end. Safe to call concurrently: the claim decides. */
export async function sendOne(
  userId: string,
  rowId: string,
  settings: OutreachSettings,
  at?: Date,
): Promise<{ outcome: RowOutcome; detail?: string }> {
  const now = at ?? new Date();
  let reservedAt = now;
  if (!(await claimRow(userId, rowId, now))) return { outcome: "skipped", detail: "claimed elsewhere" };

  const row = (await prisma.outboundEmail.findUnique({
    where: { id: rowId },
    include: { contact: { select: CONTACT_SELECT } },
  })) as RowForSend | null;
  if (!row || row.userId !== userId) return { outcome: "skipped", detail: "missing" };

  let reserved = false;
  async function set(data: Prisma.OutboundEmailUncheckedUpdateManyInput) {
    const updated = await prisma.outboundEmail.updateMany({
      where: {
        id: rowId,
        userId,
        status: "SENDING",
        claimedAt: now,
        reviewRevision: row!.reviewRevision,
        sentAt: reserved ? reservedAt : null,
      },
      data,
    });
    if (updated.count && data.status !== "APPROVED") await announceMail(userId);
    return updated.count === 1;
  }
  const release = (data: { error?: string | null; notBefore?: Date | null }) =>
    set({
      status: "APPROVED",
      claimedAt: null,
      sentAt: null,
      ...(reserved ? { mailboxId: row.mailboxId, deliveryFrom: null, deliveryFooter: null } : {}),
      ...data,
    });
  let attempted = false;
  let accepted = false;
  let recorded = false;
  try {
    // A follow-up waits for the step before it to have actually gone out.
    if (row.enrollmentId && row.step > 0) {
      const prev = await prisma.outboundEmail.findFirst({
        where: { userId, enrollmentId: row.enrollmentId, step: row.step - 1, status: "SENT" },
        select: { id: true },
      });
      if (!prev) {
        await release({ error: "Waiting for the previous step to be sent." });
        return { outcome: "waiting", detail: "previous step not sent" };
      }
    }

    const issues = await runGate(userId, row, row.contact, settings);
    if (needsFooter(row.kind) && (!settings.postalAddress?.trim() || !settings.optOutLine?.trim())) {
      issues.push({
        code: "sender_details",
        message: "Configure a postal address and plain opt-out before sending.",
      });
    }
    if (issues.length) {
      await set({ status: "HELD", claimedAt: null, holdReasons: issues as unknown as object });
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
        await release({
          notBefore: opens ?? row.notBefore,
          error: opens ? null : "The send window never opens. Check office hours in settings.",
        });
        return { outcome: "waiting", detail: `outside office hours in ${zone}` };
      }
    }

    const choice = await chooseInbox(userId, row, settings, now);
    if ("policy" in choice) {
      await set({
        status: "HELD",
        claimedAt: null,
        holdReasons: [{ code: "provider_policy", message: choice.policy }],
      });
      return { outcome: "held", detail: choice.policy };
    }
    if ("wait" in choice) {
      await release({ error: choice.wait });
      return { outcome: "waiting", detail: choice.wait };
    }
    const { thread } = choice;
    try {
      await checkOutreach(row.contactId);
    } catch (e) {
      if (!(e instanceof OpError)) throw e;
      await set({ status: "HELD", claimedAt: null, error: e.message });
      return { outcome: "held", detail: e.message };
    }
    const reservation = await attemptReservation(userId, row, choice.mailbox.id, now, at === undefined);
    if (reservation.state === "hold") {
      const message = holdMessage(reservation.code);
      await set({
        status: "HELD",
        claimedAt: null,
        holdReasons: [{ code: reservation.code, message }],
        error: message,
      });
      return { outcome: "held", detail: message };
    }
    if (reservation.state === "wait") {
      await release({ error: "Waiting for updated conditions: " + reservation.code });
      return { outcome: "waiting", detail: reservation.code };
    }
    reserved = true;
    reservedAt = reservation.reservedAt;
    const { mailbox, settings: current } = reservation;
    const text = row.body + buildFooter(row.kind, current);
    const provider = providerFor(mailbox);
    const headers = unsubscribeHeaders(row.kind, userId, row.toAddr, mailbox.email);
    try {
      attempted = true;
      const res = await provider.send(mailbox, {
        outboundId: row.id,
        from: { email: mailbox.email, name: mailbox.displayName },
        to: row.toAddr,
        subject: row.subject,
        text,
        signatureHtml: current.signatureHtml,
        inReplyTo: thread.inReplyTo,
        threadId: thread.threadId,
        headers,
      });
      accepted = true;
      const written = await set({
        status: "SENT",
        sentAt: new Date(),
        mirrorPending: true,
        providerMessageId: res.providerMessageId,
        threadId: res.threadId ?? thread.threadId,
        inReplyTo: thread.inReplyTo,
        error: null,
      });
      if (!written) throw new MaybeSentError("The send already went to review.");
      recorded = true;
      if (!(await mirrorSent(userId, row.id))) throw new Error("Delivery needs reconciliation.");
      return { outcome: "sent" };
    } catch (error) {
      if (recorded) {
        console.error("[outreach] Sent email needs CRM reconciliation");
        return { outcome: "sent", detail: "CRM reconciliation needed" };
      }
      if (accepted || error instanceof MaybeSentError) {
        const message = accepted
          ? "Provider accepted the message. Reconcile the receipt before any retry."
          : (error as MaybeSentError).message;
        await set({ status: "MAYBE_SENT", sentAt: new Date(), error: message });
        return { outcome: "maybe_sent", detail: message };
      }
      if (error instanceof OpError && mailbox.provider === "AGENTMAIL") {
        await set({
          status: "HELD",
          claimedAt: null,
          sentAt: null,
          holdReasons: [{ code: "provider_policy", message: error.message }],
        });
        return { outcome: "held", detail: error.message };
      }
      if (error instanceof MailAuthError) await recordAuthFailure(mailbox.id, error.message);
      const message = (error as Error)?.message?.slice(0, 1000) ?? "Send failed";
      await set({ status: "FAILED", sentAt: null, error: message });
      return { outcome: "failed", detail: message };
    }
  } catch {
    if (attempted) return { outcome: "maybe_sent", detail: "Recovery required" };
    await release({ error: "Checks could not finish. No provider request was made." }).catch(() => null);
    return { outcome: "waiting", detail: "Review deferred" };
  }
}

/* --------------------------------- the drain --------------------------------- */
export interface DrainSummary {
  tenants: number;
  pausedTenants: number;
  errors: number;
  interrupted: boolean;
  recovered: number;
  claims: Awaited<ReturnType<typeof recoverClaims>>;
  history: Awaited<ReturnType<typeof reconcileSent>>;
  outcomes: Record<RowOutcome, number>;
}

// Earlier effective times win. A fresh response can jump ten minutes,
// once. A deferred message returns at the later of its next opening and
// its last attempt. A permanently blocked inbox cannot own the first page.
export function dueMessages(userId: string, now: Date, limit: number) {
  return prisma.$queryRaw<{ id: string }[]>`
    SELECT o.id FROM outbound_emails o WHERE o."userId"=${userId} AND ${dueDelivery(now)}
    ORDER BY ${deliveryPriority()},
      o."lastAttemptAt" NULLS FIRST, o."createdAt",o.id LIMIT ${bounded(limit, 20, 100)}::int`;
}

type DrainOptions = {
  now?: Date;
  tenantLimit?: number;
  perTenant?: number;
  userId?: string;
  budgetMs?: number;
};

export async function recoverMail(opts: DrainOptions = {}) {
  const claims = await observedBatch(
    "scalar.outreach.recovery",
    () => recoverClaims(opts.now ?? new Date(), opts.userId),
    (r) => ({
      checked: r.returned + r.uncertain,
      completed: r.returned,
      flagged: r.uncertain,
      errors: r.errors,
      interrupted: r.interrupted,
    }),
  );
  const history = await observedBatch(
    "scalar.outreach.history",
    () => reconcileSent(opts.userId),
    (r) => ({
      checked: r.checked,
      completed: r.written,
      flagged: r.checked - r.written,
      errors: r.errors,
      interrupted: r.interrupted,
    }),
  );
  if (opts.userId === undefined) await pruneMailWaves();
  return { recovered: claims.returned + claims.uncertain, claims, history };
}

export async function sendDue(opts: DrainOptions = {}): Promise<DrainSummary> {
  const recovery = await recoverMail(opts);
  return { ...recovery, ...(await deliverDue(opts)) };
}

export async function deliverDue(opts: DrainOptions = {}, lane?: DeliveryLane) {
  if (lane && opts.userId !== undefined) throw Error("Cannot target a workspace in a delivery partition.");
  const limits = lane ? laneLimits(lane) : null;
  const now = opts.now ?? new Date();
  const end = performance.now() + bounded(opts.budgetMs, 40000, 210000);
  const outcomes: Record<RowOutcome, number> = {
    sent: 0,
    maybe_sent: 0,
    failed: 0,
    held: 0,
    waiting: 0,
    skipped: 0,
  };
  const limit = limits?.tenantLimit ?? bounded(opts.tenantLimit, 100, 500);
  const each = limits?.perTenant ?? bounded(opts.perTenant, 20, 100);
  let resumed = 0;
  let pausedTenants = 0;
  let errors = 0;
  const configured = new Map<string, OutreachSettings>();
  const visited = new Set<string>();
  async function visit(userId: string, id: string): Promise<"stop" | void> {
    if (performance.now() >= end) return "stop";
    visited.add(userId);
    let settings = configured.get(userId);
    if (!settings) {
      settings = await getOutreachSettings(userId);
      if (settings.sendingPaused || (await checkBounceRate(userId, settings, opts.now ?? new Date()))) {
        pausedTenants++;
        return "stop";
      }
      configured.set(userId, settings);
    }
    // At most one in-flight request per workspace in this run.
    // The final reservation always rechecks live settings and capacity.
    const result = await sendOne(userId, id, settings, opts.now);
    outcomes[result.outcome]++;
  }
  if (opts.userId !== undefined) {
    if (limit && each && opts.userId && performance.now() < end) {
      for (const row of await dueMessages(opts.userId, now, each)) {
        try {
          if ((await visit(opts.userId, row.id)) === "stop") break;
        } catch {
          errors++;
        }
      }
    }
  } else {
    const result = await rowTurns({
      queue: "delivery",
      now,
      tenantLimit: limit,
      lane,
      limit: limits?.attempts ?? limit * each,
      perTenant: each,
      end,
      visit,
    });
    resumed = result.resumed;
    errors += result.errors;
  }
  if (errors) console.error(JSON.stringify({ event: "sales.delivery.deferred", errors }));
  return {
    tenants: visited.size,
    pausedTenants,
    resumed,
    errors,
    interrupted: performance.now() >= end,
    outcomes,
  };
}
