// Connected sending inboxes: the ops layer behind the REST routes, the MCP
// read tool and the send engine. userId-first, ownership checked, credentials
// sealed and never returned.

import { adminChange, type AdminIdentity } from "@/lib/admetos/admin";
import { prisma } from "@/lib/prisma";
import type { Mailbox, MailboxProvider, MailboxStatus } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { sealJson } from "@/lib/outreach/secret-box";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { providerFor } from "@/lib/outreach/providers";
import { verifySmtpCredentials, assertPublicMailHost } from "@/lib/outreach/providers/smtp";
import type { OAuthCredentials, SmtpCredentials } from "@/lib/outreach/providers/shared";
import { capacityFilter, effectiveDailyCap } from "@/lib/outreach/warmup";
import { isInsideWindow, startOfLocalDay } from "@/lib/outreach/send-window";

/** Every column except the sealed credentials. */
import {canStartOutreach,waitingForReplies} from "./inbox-readiness";

export const MAILBOX_PUBLIC_SELECT = {
  id: true,
  provider: true,
  email: true,
  displayName: true,
  status: true,
  statusReason: true,
  dailyCap: true,
  warmupStartedAt: true,
  warmupStartSends: true,
  warmupDailyIncrease: true,
  campaignIds: true,
  lastSyncedAt: true,
  syncPendingSince:true,
  readFailures: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type PublicMailbox = Omit<Mailbox, "credentials" | "syncCursor" | "userId" | "readAttemptAt" | "syncSince">;

export interface MailboxView extends PublicMailbox {
  sentToday: number;
  capToday: number;
}

/** Sends that count toward caps since local midnight (tenant default zone), per inbox. */
export async function sentTodayByMailbox(userId: string, now = new Date()): Promise<Map<string, number>> {
  const settings = await getOutreachSettings(userId);
  const since = startOfLocalDay(now, settings.defaultTimezone);
  const rows = await prisma.outboundEmail.groupBy({
    by: ["mailboxId"],
    where: {
      userId,
      status: { in: ["SENT", "MAYBE_SENT", "SENDING"] },
      ...capacityFilter(),
      sentAt: { gte: since },
    },
    _count: { _all: true },
  });
  const out = new Map<string, number>();
  for (const r of rows) if (r.mailboxId) out.set(r.mailboxId, r._count._all);
  return out;
}

export async function listMailboxes(userId: string): Promise<MailboxView[]> {
  const [boxes, sent] = await Promise.all([
    prisma.mailbox.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: MAILBOX_PUBLIC_SELECT,
    }),
    sentTodayByMailbox(userId),
  ]);
  const now = new Date();
  return boxes.map((b) => ({ ...b, sentToday: sent.get(b.id) ?? 0, capToday: effectiveDailyCap(b, now) }));
}

async function getOwned(userId: string, id: string): Promise<Mailbox> {
  const box = await prisma.mailbox.findUnique({ where: { id } });
  if (!box || box.userId !== userId) throw new OpError("Inbox not found", 404);
  return box;
}

function toPublic(b: Mailbox): PublicMailbox {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { credentials, syncCursor, userId, readAttemptAt, syncSince, ...rest } = b;
  return rest;
}

export async function getMailbox(userId: string, id: string): Promise<PublicMailbox> {
  return toPublic(await getOwned(userId, id));
}

/** A provider may complete a login after an admin has lost their role.
 * Only store credentials inside a fresh, workspace-locked authorization. */
function commitConnection(
  actor: AdminIdentity,
  data: { email: string; provider: MailboxProvider; credentials: string; displayName?: string | null },
) {
  const userId = actor.account.id;
  const { email, provider, credentials, displayName } = data;
  return adminChange(actor, async (tx) => {
    const found = await tx.mailbox.findUnique({ where: { userId_email: { userId, email } } });
    if (found && found.provider !== provider)
      throw new OpError("A different provider uses this address. Review the existing inbox first.", 409);
    const saved = found
      ? await tx.mailbox.update({
          where: { id: found.id, userId },
          data: {
            credentials,
            ...(displayName ? { displayName } : {}),
            // Reauthentication does not lift a pause or grant permission to send.
            ...(found.status === "ERROR"
              ? { status: "PAUSED", statusReason: "Review the reconnected inbox before resuming." }
              : {}),
          },
        })
      : await tx.mailbox.create({
          data: {
            userId,
            email,
            provider,
            displayName: displayName ?? null,
            credentials,
            warmupStartedAt: new Date(),
          },
        });
    return toPublic(saved);
  });
}

export async function upsertOAuthMailbox(
  actor: AdminIdentity,
  input: {
    provider: Extract<MailboxProvider, "GMAIL" | "MICROSOFT">;
    email: string;
    displayName?: string | null;
    creds: OAuthCredentials;
  },
): Promise<PublicMailbox> {
  return commitConnection(actor, {
    provider: input.provider,
    email: input.email.trim().toLowerCase(),
    displayName: input.displayName,
    credentials: sealJson(input.creds),
  });
}

export interface SmtpConnectInput extends SmtpCredentials {
  email: string;
  displayName?: string | null;
}

/** Verify SMTP + IMAP login first. Store only the working connection. */
export async function connectSmtpMailbox(
  actor: AdminIdentity,
  input: SmtpConnectInput,
): Promise<PublicMailbox> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new OpError("Enter a valid email address", 400);
  assertPublicMailHost(input.smtpHost);
  assertPublicMailHost(input.imapHost);
  const creds: SmtpCredentials = {
    smtpHost: input.smtpHost.trim(),
    smtpPort: input.smtpPort,
    imapHost: input.imapHost.trim(),
    imapPort: input.imapPort,
    user: input.user,
    pass: input.pass,
    secure: input.secure,
  };
  const check = await verifySmtpCredentials(creds);
  if (!check.ok) throw new OpError("Could not verify both SMTP and IMAP. Check the connection details.", 400);
  return commitConnection(actor, {
    provider: "SMTP",
    email,
    displayName: input.displayName,
    credentials: sealJson(creds),
  });
}

const changed = () => new OpError("Inbox changed. Refresh before continuing.", 409);
const connectionFailure = "Check the address, provider settings and DNS before resuming.";
export async function testMailbox(actor: AdminIdentity, id: string) {
  const userId = actor.account.id;
  const box = await getOwned(userId, id);
  let result: { ok: boolean; error?: string };
  try {
    result = await providerFor(box).verify(box);
  } catch (error) {
    result = { ok: false, error: error instanceof OpError ? error.message : connectionFailure };
  }
  return adminChange(actor, async (tx) => {
    const where = { id, userId, updatedAt: box.updatedAt };
    // An OAuth verify can rotate a token. Match the original connection
    // and never resume a sender on a successful test.
    const current = await tx.mailbox.findFirst({
      where: { id, userId, email: box.email, provider: box.provider },
    });
    if (!current || current.status !== box.status) throw changed();
    if (box.provider === "AGENTMAIL" && +current.updatedAt !== +box.updatedAt) throw changed();
    if (result.ok && box.status !== "ERROR") return { ok: true };
    const reason = result.ok ? "Connection verified. Resume when you are ready." : connectionFailure;
    const saved = await tx.mailbox.updateMany({
      where,
      data: { status: result.ok || box.status === "PAUSED" ? "PAUSED" : "ERROR", statusReason: reason },
    });
    if (!saved.count) throw changed();
    return result.ok ? { ok: true } : { ok: false, error: reason };
  });
}

type ChangeStatus = Extract<MailboxStatus, "ACTIVE" | "PAUSED">;
export interface MailboxPatch {
  displayName?: string | null;
  status?: ChangeStatus;
  dailyCap?: number;
  warmupStartSends?: number;
  warmupDailyIncrease?: number;
  warmup?: "start" | "stop";
  campaignIds?: string[];
}

export async function updateMailbox(actor: AdminIdentity, id: string, patch: MailboxPatch) {
  const userId = actor.account.id;
  const prior = await getOwned(userId, id);
  if (!Object.keys(patch).length) return toPublic(prior);
  const { status } = patch;
  const agent = prior.provider === "AGENTMAIL";
  if (agent && patch.campaignIds?.length) throw new OpError("AgentMail accepts verified replies only.", 409);
  const verify = agent && status === "ACTIVE";
  if (verify) {
    try {
      const proof = await providerFor(prior).verify(prior);
      if (!proof.ok) throw new OpError(connectionFailure, 409);
    } catch (error) {
      if (error instanceof OpError) throw error;
      throw new OpError(connectionFailure, 409);
    }
  }
  return adminChange(actor, async (tx) => {
    if (patch.campaignIds?.length) {
      const owned = await tx.campaign.count({ where: { userId, id: { in: patch.campaignIds } } });
      if (owned !== new Set(patch.campaignIds).size) throw new OpError("Campaign not found", 404);
    }
    const firstActivation = verify && !prior.warmupStartedAt;
    const saved = await tx.mailbox.updateMany({
      where: {
        id,
        userId,
        provider: prior.provider,
        ...(status === "PAUSED" ? {} : { updatedAt: prior.updatedAt }),
      },
      data: {
        ...(status ? { status, statusReason: status === "PAUSED" ? "Paused by you" : null } : {}),
        ...(patch.displayName !== undefined ? { displayName: patch.displayName?.trim() || null } : {}),
        ...(patch.dailyCap !== undefined ? { dailyCap: patch.dailyCap } : {}),
        ...(patch.warmupStartSends !== undefined ? { warmupStartSends: patch.warmupStartSends } : {}),
        ...(patch.warmupDailyIncrease !== undefined
          ? { warmupDailyIncrease: patch.warmupDailyIncrease }
          : {}),
        ...(patch.warmup === "start" || firstActivation
          ? { warmupStartedAt: new Date() }
          : patch.warmup === "stop"
            ? { warmupStartedAt: null }
            : {}),
        ...(patch.campaignIds !== undefined ? { campaignIds: [...new Set(patch.campaignIds)] } : {}),
      },
    });
    if (!saved.count) throw changed();
    return tx.mailbox.findUniqueOrThrow({ where: { id, userId }, select: MAILBOX_PUBLIC_SELECT });
  });
}

export async function removeMailbox(actor: AdminIdentity, id: string) {
  const userId = actor.account.id;
  return adminChange(actor, async (tx) => {
    const box = await tx.mailbox.findFirst({ where: { id, userId }, select: { id: true } });
    if (!box) throw new OpError("Inbox not found", 404);
    // An outstanding dispatch needs a provider receipt before a disconnect.
    const working = await tx.outboundEmail.findFirst({
      where: { userId, mailboxId: id, status: { in: ["SENDING", "MAYBE_SENT"] } },
      select: { id: true },
    });
    if (working) throw new OpError("Reconcile pending sends before removing this inbox.", 409);
    // A foreign-key SetNull must not silently reassign an approved message.
    await tx.outboundEmail.updateMany({
      where: { userId, mailboxId: id, status: { in: ["PENDING_APPROVAL", "APPROVED", "HELD"] } },
      data: {
        status: "HELD",
        approvedBy: null,
        approvedAt: null,
        approvalStamp:null,reviewRevision:{increment:1},
        claimedAt: null,
        holdReasons: [
          {
            code: "sender_removed",
            message: "The original inbox was removed. Review the sender before approval.",
          },
        ],
      },
    });
    await tx.mailbox.delete({ where: { id, userId } });
    return { id, removed: true };
  });
}

/* ---------------------------------- status ---------------------------------- */

/** One read for "can Scalar send right now, and how much more today". */
export async function sendingStatus(userId: string, now = new Date()) {
  const [settings, boxes, waiting, repliesPending] = await Promise.all([
    getOutreachSettings(userId),
    listMailboxes(userId),
    prisma.outboundEmail.groupBy({
      by: ["status"],
      where: { userId, status: { in: ["PENDING_APPROVAL", "HELD", "APPROVED", "MAYBE_SENT"] } },
      _count: { _all: true },
    }),
    waitingForReplies(prisma,userId),
  ]);
  const active = boxes.filter((b) => b.status === "ACTIVE");
  const sentToday = boxes.reduce((n, b) => n + b.sentToday, 0);
  const inboxRoom = active.reduce((n, b) => n + Math.max(0, b.capToday - b.sentToday), 0);
  const campaigns = active
    .filter((b) => b.provider !== "AGENTMAIL" && canStartOutreach(b,now))
    .reduce((n, b) => n + Math.max(0, b.capToday - b.sentToday), 0);
  return {
    paused: settings.sendingPaused,
    pausedReason: settings.sendingPausedReason,
    autopilot: settings.autopilot,
    autopilotIncludeWaiting:settings.autopilot && settings.autopilotIncludeWaiting,
    sentToday,
    maxDailySends: settings.maxDailySends,
    repliesPending,
    campaignRoom: settings.sendingPaused || repliesPending
      ? 0
      : Math.max(0, Math.min(campaigns, settings.maxDailySends - sentToday)),
    roomToday: Math.max(0, Math.min(inboxRoom, settings.maxDailySends - sentToday)),
    inboxes: boxes.map((b) => ({
      id: b.id,
      email: b.email,
      provider: b.provider,
      requestedRepliesOnly: b.provider === "AGENTMAIL",
      readReady:canStartOutreach(b,now),
      catchingUp:!!b.syncPendingSince,
      status: b.status,
      statusReason: b.statusReason,
      sentToday: b.sentToday,
      capToday: b.capToday,
    })),
    window: {
      startHour: settings.sendWindowStart,
      endHour: settings.sendWindowEnd,
      days: settings.sendWindowDays,
      note: "Office hours use the recipient's time zone. AgentMail only accepts verified replies within the daily limits.",
      openNowInDefaultZone: isInsideWindow(now, settings.defaultTimezone, settings),
      defaultTimezone: settings.defaultTimezone,
    },
    outbox: Object.fromEntries(waiting.map((w) => [w.status, w._count._all])),
  };
}

/* ------------------------ read health (for the inbox sync) ------------------------ */

const ERROR_AFTER_FAILURES = 3;

/** Record a failed read so Today can say "can't read inbox" with the reason. */
export async function recordReadFailure(
  mailboxId: string,
  error: string,
  opts: { auth?: boolean } = {},
): Promise<void> {
  const box = await prisma.mailbox.update({
    where: { id: mailboxId },
    data: { readFailures: { increment: 1 }, statusReason: `Can't read inbox: ${error}`.slice(0, 500) },
  });
  if (opts.auth || box.readFailures >= ERROR_AFTER_FAILURES) {
    await prisma.mailbox.update({ where: { id: mailboxId }, data: { status: "ERROR" } });
  }
}

export async function recordReadSuccess(mailboxId: string, cursor: string | null): Promise<void> {
  const box = await prisma.mailbox.findUnique({
    where: { id: mailboxId },
    select: { status: true, statusReason: true },
  });
  const clearReason = box?.statusReason?.startsWith("Can't read inbox") ?? false;
  await prisma.mailbox.update({
    where: { id: mailboxId },
    data: {
      syncCursor: cursor,
      syncSince:null, syncPendingSince:new Date(),
      readFailures: 0,
      ...(clearReason
        ? { statusReason: null, ...(box?.status === "ERROR" ? { status: "ACTIVE" as const } : {}) }
        : {}),
    },
  });
}

/** Mark an inbox broken after the provider refused its credentials on send. */
export async function recordAuthFailure(mailboxId: string, error: string): Promise<void> {
  await prisma.mailbox.update({
    where: { id: mailboxId },
    data: { status: "ERROR", statusReason: error.slice(0, 500), readFailures: { increment: 1 } },
  });
}
