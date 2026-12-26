// Connected sending inboxes: the ops layer behind the REST routes, the MCP
// read tool and the send engine. userId-first, ownership checked, credentials
// sealed and never returned.

import { prisma } from "@/lib/prisma";
import type { Mailbox, MailboxProvider, MailboxStatus } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { sealJson } from "@/lib/outreach/secret-box";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { providerFor } from "@/lib/outreach/providers";
import { verifySmtpCredentials, assertPublicMailHost } from "@/lib/outreach/providers/smtp";
import type { OAuthCredentials, SmtpCredentials } from "@/lib/outreach/providers/shared";
import { COUNTED_KINDS, effectiveDailyCap } from "@/lib/outreach/warmup";
import { isInsideWindow, startOfLocalDay } from "@/lib/outreach/send-window";

/** Every column except the sealed credentials. */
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
  readFailures: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type PublicMailbox = Omit<Mailbox, "credentials" | "syncCursor" | "userId">;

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
    where: { userId, status: { in: ["SENT", "MAYBE_SENT", "SENDING"] }, kind: { in: [...COUNTED_KINDS] }, sentAt: { gte: since } },
    _count: { _all: true },
  });
  const out = new Map<string, number>();
  for (const r of rows) if (r.mailboxId) out.set(r.mailboxId, r._count._all);
  return out;
}

export async function listMailboxes(userId: string): Promise<MailboxView[]> {
  const [boxes, sent] = await Promise.all([
    prisma.mailbox.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: MAILBOX_PUBLIC_SELECT }),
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
  const { credentials, syncCursor, userId, ...rest } = b;
  return rest;
}

export async function getMailbox(userId: string, id: string): Promise<PublicMailbox> {
  return toPublic(await getOwned(userId, id));
}

/** Save (or refresh) an OAuth-connected inbox after the provider callback. */
export async function upsertOAuthMailbox(
  userId: string,
  input: { provider: Extract<MailboxProvider, "GMAIL" | "MICROSOFT">; email: string; displayName?: string | null; creds: OAuthCredentials },
): Promise<PublicMailbox> {
  const email = input.email.trim().toLowerCase();
  const credentials = sealJson(input.creds);
  const box = await prisma.mailbox.upsert({
    where: { userId_email: { userId, email } },
    create: { userId, provider: input.provider, email, displayName: input.displayName ?? null, credentials, warmupStartedAt: new Date() },
    update: { provider: input.provider, credentials, status: "ACTIVE", statusReason: null, readFailures: 0, ...(input.displayName ? { displayName: input.displayName } : {}) },
  });
  return toPublic(box);
}

export interface SmtpConnectInput extends SmtpCredentials {
  email: string;
  displayName?: string | null;
}

/** Verify SMTP + IMAP login first; only a working inbox is saved. */
export async function connectSmtpMailbox(userId: string, input: SmtpConnectInput): Promise<PublicMailbox> {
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
  if (!check.ok) throw new OpError(`Could not sign in to that inbox. ${check.error ?? ""}`.trim(), 400);
  const credentials = sealJson(creds);
  const box = await prisma.mailbox.upsert({
    where: { userId_email: { userId, email } },
    create: { userId, provider: "SMTP", email, displayName: input.displayName ?? null, credentials, warmupStartedAt: new Date() },
    update: { provider: "SMTP", credentials, status: "ACTIVE", statusReason: null, readFailures: 0, ...(input.displayName ? { displayName: input.displayName } : {}) },
  });
  return toPublic(box);
}

/** "Test connection": a cheap credential check that also fixes the status. */
export async function testMailbox(userId: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const box = await getOwned(userId, id);
  let result: { ok: boolean; error?: string };
  try {
    result = await providerFor(box).verify(box);
  } catch (e) {
    result = { ok: false, error: (e as Error).message };
  }
  if (result.ok) {
    await prisma.mailbox.update({
      where: { id },
      data: { readFailures: 0, ...(box.status === "ERROR" ? { status: "ACTIVE", statusReason: null } : {}) },
    });
  } else {
    await prisma.mailbox.update({ where: { id }, data: { status: "ERROR", statusReason: (result.error ?? "Connection failed").slice(0, 500) } });
  }
  return result;
}

export async function setMailboxStatus(userId: string, id: string, status: Extract<MailboxStatus, "ACTIVE" | "PAUSED">, reason?: string | null) {
  const prior=await getOwned(userId, id);
  const firstActivation=prior.provider==="AGENTMAIL" && status==="ACTIVE" && !prior.warmupStartedAt;
  const box = await prisma.mailbox.update({
    where: { id },
    data: { ...(firstActivation?{warmupStartedAt:new Date()}:{}), status, statusReason: status === "PAUSED" ? reason ?? "Paused by you" : null, ...(status === "ACTIVE" ? { readFailures: 0 } : {}) },
  });
  return toPublic(box);
}

export interface MailboxPatch {
  displayName?: string | null;
  dailyCap?: number;
  warmupStartSends?: number;
  warmupDailyIncrease?: number;
  /** "start" restarts the ramp today; "stop" ends warmup (full dailyCap). */
  warmup?: "start" | "stop";
  campaignIds?: string[];
}

export async function updateMailbox(userId: string, id: string, patch: MailboxPatch) {
  await getOwned(userId, id);
  if (patch.campaignIds?.length) {
    const owned = await prisma.campaign.count({ where: { userId, id: { in: patch.campaignIds } } });
    if (owned !== new Set(patch.campaignIds).size) throw new OpError("Campaign not found", 404);
  }
  const box = await prisma.mailbox.update({
    where: { id },
    data: {
      ...(patch.displayName !== undefined ? { displayName: patch.displayName?.trim() || null } : {}),
      ...(patch.dailyCap !== undefined ? { dailyCap: patch.dailyCap } : {}),
      ...(patch.warmupStartSends !== undefined ? { warmupStartSends: patch.warmupStartSends } : {}),
      ...(patch.warmupDailyIncrease !== undefined ? { warmupDailyIncrease: patch.warmupDailyIncrease } : {}),
      ...(patch.warmup === "start" ? { warmupStartedAt: new Date() } : patch.warmup === "stop" ? { warmupStartedAt: null } : {}),
      ...(patch.campaignIds !== undefined ? { campaignIds: [...new Set(patch.campaignIds)] } : {}),
    },
  });
  return toPublic(box);
}

export async function removeMailbox(userId: string, id: string) {
  await getOwned(userId, id);
  // Approved emails pinned to this inbox fall back to "any inbox" (SetNull on delete).
  await prisma.mailbox.delete({ where: { id } });
  return { id, removed: true };
}

/* ---------------------------------- status ---------------------------------- */

/** One read for "can Scalar send right now, and how much more today". */
export async function sendingStatus(userId: string, now = new Date()) {
  const [settings, boxes, waiting] = await Promise.all([
    getOutreachSettings(userId),
    listMailboxes(userId),
    prisma.outboundEmail.groupBy({ by: ["status"], where: { userId, status: { in: ["PENDING_APPROVAL", "HELD", "APPROVED", "MAYBE_SENT"] } }, _count: { _all: true } }),
  ]);
  const active = boxes.filter((b) => b.status === "ACTIVE");
  const sentToday = boxes.reduce((n, b) => n + b.sentToday, 0);
  const inboxRoom = active.reduce((n, b) => n + Math.max(0, b.capToday - b.sentToday), 0);
  return {
    paused: settings.sendingPaused,
    pausedReason: settings.sendingPausedReason,
    autopilot: settings.autopilot,
    sentToday,
    maxDailySends: settings.maxDailySends,
    roomToday: Math.max(0, Math.min(inboxRoom, settings.maxDailySends - sentToday)),
    inboxes: boxes.map((b) => ({ id: b.id, email: b.email, provider: b.provider, status: b.status, statusReason: b.statusReason, sentToday: b.sentToday, capToday: b.capToday })),
    window: {
      startHour: settings.sendWindowStart,
      endHour: settings.sendWindowEnd,
      days: settings.sendWindowDays,
      note: "Office hours apply in each recipient's own time zone; replies are never held.",
      openNowInDefaultZone: isInsideWindow(now, settings.defaultTimezone, settings),
      defaultTimezone: settings.defaultTimezone,
    },
    outbox: Object.fromEntries(waiting.map((w) => [w.status, w._count._all])),
  };
}

/* ------------------------ read health (for the inbox sync) ------------------------ */

const ERROR_AFTER_FAILURES = 3;

/** Record a failed read so Today can say "can't read inbox" with the reason. */
export async function recordReadFailure(mailboxId: string, error: string, opts: { auth?: boolean } = {}): Promise<void> {
  const box = await prisma.mailbox.update({
    where: { id: mailboxId },
    data: { readFailures: { increment: 1 }, statusReason: `Can't read inbox: ${error}`.slice(0, 500) },
  });
  if (opts.auth || box.readFailures >= ERROR_AFTER_FAILURES) {
    await prisma.mailbox.update({ where: { id: mailboxId }, data: { status: "ERROR" } });
  }
}

export async function recordReadSuccess(mailboxId: string, cursor: string | null): Promise<void> {
  const box = await prisma.mailbox.findUnique({ where: { id: mailboxId }, select: { status: true, statusReason: true } });
  const clearReason = box?.statusReason?.startsWith("Can't read inbox") ?? false;
  await prisma.mailbox.update({
    where: { id: mailboxId },
    data: {
      syncCursor: cursor,
      lastSyncedAt: new Date(),
      readFailures: 0,
      ...(clearReason ? { statusReason: null, ...(box?.status === "ERROR" ? { status: "ACTIVE" as const } : {}) } : {}),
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
