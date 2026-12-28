// Inbox sync (Card 0020, gap row 14). For every ACTIVE mailbox: fetch what is
// new since the stored cursor, store each message once (unique on mailbox +
// provider message id, both directions: sent-folder copies too), match the
// contact by exact address within the tenant (never by name), save the cursor,
// then run the reply handler on the new INBOUND rows.
//
// Can't read an inbox three times in a row: the mailbox shows "Scalar can't
// read this inbox: <reason>" and sending is held for the tenant with reason
// "inbox_unreadable:<mailboxId>", unless a human already paused sending. The
// next successful read clears that specific hold (and only that one).

import { rowTurns } from "./row-turns";
import { backgroundWork } from "@/lib/wallet/context";
import { announceMail } from "@/lib/sales/live";
import { prisma } from "@/lib/prisma";
import { Prisma, type Mailbox } from "@/generated/prisma/client";
import { providerFor } from "@/lib/outreach/providers";
import type { FetchedMessage, FetchResult } from "@/lib/outreach/providers/types";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { normalizeEmail } from "@/lib/outreach/suppression";
import { handleInboundMessage } from "@/lib/outreach/reply-handler";

export const READ_FAILURE_LIMIT = 3;
export const UNREADABLE_PREFIX = "Scalar can't read this inbox: ";
const BODY_CAP = 100_000;
const KEPT_HEADERS = [
  "auto-submitted",
  "x-autoreply",
  "x-autorespond",
  "precedence",
  "x-auto-response-suppress",
  "list-unsubscribe",
  "list-id",
  "content-type",
  "x-failed-recipients",
  "reply-to",
  "message-id",
  "in-reply-to",
  "references",
];

export function holdReason(mailboxId: string): string {
  return `inbox_unreadable:${mailboxId}`;
}

/** "Dana <dana@acme.com>" -> "dana@acme.com" (lowercased); the input when no brackets. */
export function extractAddress(raw: string | null | undefined): string {
  const s = String(raw ?? "").trim();
  const angle = s.match(/<([^<>\s]+@[^<>\s]+)>/);
  if (angle) return normalizeEmail(angle[1]);
  const bare = s.match(/[^\s<>,;"']+@[^\s<>,;"']+/);
  return normalizeEmail(bare ? bare[0] : s);
}

function keptHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) {
    const key = k.toLowerCase();
    if (KEPT_HEADERS.includes(key)) out[key] = String(v).slice(0, 2000);
  }
  return out;
}

async function matchContact(userId: string, addr: string): Promise<string | null> {
  if (!addr.includes("@")) return null;
  const matches = await prisma.contact.findMany({
    where: { userId, email: { equals: addr, mode: "insensitive" } },
    take: 2,
    select: { id: true },
  });
  // Duplicate addresses may belong to a shared role. Never pick a person
  // by insertion order. Address-level suppressions still apply.
  return matches.length === 1 ? matches[0].id : null;
}

/** Store one fetched message. Returns the new row id, or null when it was already stored. */
export async function storeMessage(
  mailbox: Pick<Mailbox, "id" | "userId">,
  m: FetchedMessage,
): Promise<{ id: string; direction: "INBOUND" | "OUTBOUND" } | null> {
  const existing = await prisma.mailMessage.findUnique({
    where: { mailboxId_providerMessageId: { mailboxId: mailbox.id, providerMessageId: m.providerMessageId } },
    select: { id: true },
  });
  if (existing) return null;
  const fromAddr = extractAddress(m.from);
  const toAddr = m.to ? extractAddress(m.to) : null;
  const counterpart = m.direction === "INBOUND" ? fromAddr : toAddr;
  const contactId = counterpart ? await matchContact(mailbox.userId, counterpart) : null;
  try {
    const row = await prisma.mailMessage.create({
      data: {
        userId: mailbox.userId,
        mailboxId: mailbox.id,
        contactId,
        direction: m.direction,
        providerMessageId: m.providerMessageId,
        threadId: m.threadId ?? null,
        inReplyTo: m.inReplyTo ?? null,
        fromAddr,
        toAddr,
        subject: m.subject?.slice(0, 1000) ?? null,
        body: (m.text ?? "").slice(0, BODY_CAP),
        receivedAt: m.receivedAt,
        senderDomainVerified: m.senderDomainVerified ?? null,
        headers: keptHeaders(m.headers),
      },
      select: { id: true },
    });
    return { id: row.id, direction: m.direction };
  } catch (e) {
    // A concurrent sync stored it first.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return null;
    throw e;
  }
}

// A slower replica cannot advance or rewind a newer checkpoint. OAuth
// token refreshes can update credentials without changing the cursor.
function checkpoint(mailbox: Mailbox) {
  return {
    id: mailbox.id,
    userId: mailbox.userId,
    provider: mailbox.provider,
    email: mailbox.email,
    syncCursor: mailbox.syncCursor,
    lastSyncedAt: mailbox.lastSyncedAt,
    readFailures: mailbox.readFailures,
    status: mailbox.status,
    readAttemptAt: mailbox.readAttemptAt,
    syncPendingSince: mailbox.syncPendingSince,
    syncSince: mailbox.syncSince,
  };
}
async function markReadFailure(mailbox: Mailbox, reason: string, immediate = false): Promise<void> {
  const failures = Math.max(mailbox.readFailures + 1, immediate ? READ_FAILURE_LIMIT : 0);
  await getOutreachSettings(mailbox.userId);
  await prisma.$transaction(async (tx) => {
    const result = await tx.mailbox.updateMany({
      where: checkpoint(mailbox),
      data: {
        readFailures: failures,
        ...(failures >= READ_FAILURE_LIMIT ? { statusReason: UNREADABLE_PREFIX + reason } : {}),
      },
    });
    if (!result.count || failures < READ_FAILURE_LIMIT) return;
    // Do not overwrite a human pause or another inbox hold.
    await tx.outreachSettings.updateMany({
      where: { userId: mailbox.userId, sendingPaused: false },
      data: { sendingPaused: true, sendingPausedReason: holdReason(mailbox.id), sendingPausedAt: new Date() },
    });
  });
}

async function markReadSuccess(mailbox: Mailbox, page: FetchResult, started: Date): Promise<void> {
  const reset = page.reset || !mailbox.syncCursor;
  const since = reset || !mailbox.syncSince ? started : mailbox.syncSince;
  // A final page may cover only the period that was visible when the
  // first page was requested. Never extend coverage through a backlog.
  const bound = reset || !mailbox.syncPendingSince ? started : mailbox.syncPendingSince;
  const through = new Date(Math.min(started.getTime(), bound.getTime(), page.through?.getTime() ?? Infinity));
  if (!Number.isFinite(through.getTime()) || !page.cursor) throw new Error("Missing inbox checkpoint.");
  if (page.more) {
    if (page.cursor === mailbox.syncCursor) throw new Error("Inbox sync made no progress.");
    await prisma.mailbox.updateMany({
      where: checkpoint(mailbox),
      data: { syncCursor: page.cursor, syncSince: since, syncPendingSince: bound },
    });
    return;
  }
  await prisma.$transaction(async (tx) => {
    const result = await tx.mailbox.updateMany({
      where: checkpoint(mailbox),
      data: {
        syncCursor: page.cursor,
        syncSince: since,
        syncPendingSince: null,
        lastSyncedAt: through,
        readFailures: 0,
        ...(mailbox.statusReason?.startsWith(UNREADABLE_PREFIX) ? { statusReason: null } : {}),
      },
    });
    if (!result.count) return;
    if (through > since) {
      await tx.$executeRaw`INSERT INTO scalar_inbox_windows ("mailboxId",since,through)
        VALUES (${mailbox.id},${since},${through})
        ON CONFLICT ("mailboxId",since) DO UPDATE
        SET through=GREATEST(scalar_inbox_windows.through,EXCLUDED.through)`;
    }
    // Carry the hold over if a different active inbox still cannot sync.
    const own = await tx.$queryRaw<{ userId: string }[]>`SELECT "userId" FROM outreach_settings
      WHERE "userId"=${mailbox.userId} AND "sendingPaused" AND "sendingPausedReason"=${holdReason(mailbox.id)} FOR UPDATE`;
    if (!own.length) return;
    const other = await tx.mailbox.findFirst({
      where: { userId: mailbox.userId, status: "ACTIVE", readFailures: { gte: READ_FAILURE_LIMIT } },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    await tx.outreachSettings.updateMany({
      where: { userId: mailbox.userId, sendingPaused: true, sendingPausedReason: holdReason(mailbox.id) },
      data: other
        ? { sendingPausedReason: holdReason(other.id) }
        : { sendingPaused: false, sendingPausedReason: null, sendingPausedAt: null },
    });
  });
}

export interface SyncResult {
  skipped?: boolean;
  mailboxId: string;
  ok: boolean;
  stored: number;
  handled: number;
  error?: string;
}

/** Sync one mailbox and handle its new inbound mail. Never throws. */
export async function syncMailbox(input: Mailbox, end = Infinity, issuer?: string): Promise<SyncResult> {
  // Claim only this cursor. No database locks span remote calls. If the
  // process exits during a read, leave a visible, resumable pending page.
  const started = new Date();
  const attempt = new Date(Math.max(started.getTime(), (input.readAttemptAt?.getTime() ?? 0) + 1));
  const data = { readAttemptAt: attempt, syncPendingSince: input.syncPendingSince ?? started };
  const claimed = await prisma.mailbox.updateMany({
    where: {
      ...checkpoint(input),
      ...(issuer ? { user: { admetosWorkspace: { issuer, endedAt: null } } } : {}),
    },
    data,
  });
  if (!claimed.count) return { mailboxId: input.id, ok: true, stored: 0, handled: 0, skipped: true };
  const mailbox = { ...input, ...data };
  let fetched: FetchResult;
  try {
    fetched = await providerFor(mailbox).fetchSince(mailbox, mailbox.syncCursor);
  } catch {
    const error = "Could not retrieve this inbox. Check the provider connection.";
    await markReadFailure(mailbox, error).catch(() =>
      console.error("[inbox-sync] failure bookkeeping failed"),
    );
    await announceMail(mailbox.userId);
    return { mailboxId: mailbox.id, ok: false, stored: 0, handled: 0, error };
  }
  let failed = false;
  const fresh: string[] = [];
  let stored = 0;
  for (const m of fetched.messages) {
    try {
      const row = await storeMessage(mailbox, m);
      if (!row) continue;
      stored++;
      if (row.direction === "INBOUND") fresh.push(row.id);
    } catch {
      failed = true;
    }
  }
  const error = "A message could not be stored. The next sync will replay this page.";
  if (!failed) {
    try {
      await markReadSuccess(mailbox, fetched, started);
    } catch {
      failed = true;
    }
  }
  if (failed) await markReadFailure(mailbox, error, true);
  let handled = 0;
  for (const id of fresh) {
    // A committed inbound row still blocks outreach while waiting for the next pass.
    if (performance.now() >= end) break;
    try {
      await handleInboundMessage(mailbox.userId, id);
      handled++;
    } catch {
      console.error("[inbox-sync] reply handler failed");
    }
  }
  await announceMail(mailbox.userId);
  return { mailboxId: mailbox.id, ok: !failed, stored, handled, ...(failed ? { error } : {}) };
}

// Use a separate budget for committed replies. Do not let a long page
// of new mail block a previous unsubscribe left by an interrupted worker.
export async function retryInbound(limit = 100) {
  const affected = new Set<string>();
  let handled = 0;
  const issuer = process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "");
  const result = await rowTurns({
    queue: "reply",
    now: new Date(),
    limit,
    perTenant: limit,
    end: performance.now() + 25000,
    visit: (userId, id) =>
      backgroundWork(
        "replies",
        async () => {
          if (
            !issuer ||
            !(await prisma.admetosWorkspace.findFirst({
              where: { workspaceId: userId, issuer, endedAt: null },
              select: { id: true },
            }))
          )
            return "stop" as const;
          const reply = await handleInboundMessage(userId, id);
          if (reply.skipped === "already handled") return;
          handled++;
          affected.add(userId);
        },
        userId,
      ),
  });
  const ids = Array.from(affected);
  for (let i = 0; i < ids.length; i += 4)
    await Promise.all(ids.slice(i, i + 4).map((id) => announceMail(id)));
  if (result.errors)
    console.error(JSON.stringify({ event: "sales.replies.deferred", errors: result.errors }));
  return {
    handled,
    attempts: result.attempts,
    tenants: result.tenants,
    failed: result.errors,
    interrupted: result.interrupted,
  };
}

export async function handleLeftovers(limit = 100) {
  return (await retryInbound(limit)).handled;
}

export async function syncDueInboxes(limit = 500) {
  const issuer = process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "");
  const end = performance.now() + 40000;
  let mailboxes = 0;
  let failed = 0;
  let stored = 0;
  let handled = 0;
  const result = await rowTurns({
    queue: "inbox",
    now: new Date(),
    limit,
    perTenant: limit,
    end,
    visit: (userId, id) =>
      backgroundWork(
        "replies",
        async () => {
          if (!issuer) return "stop" as const;
          const box = await prisma.mailbox.findFirst({ where: { id, userId, status: "ACTIVE" } });
          if (!box) return;
          const r = await syncMailbox(box, end, issuer);
          if (r.skipped) return;
          mailboxes++;
          if (!r.ok) failed++;
          stored += r.stored;
          handled += r.handled;
        },
        userId,
      ),
  });
  const read = mailboxes - failed;
  failed += result.errors;
  if (failed) console.error(JSON.stringify({ event: "sales.inboxes.deferred", failed }));
  return {
    mailboxes,
    read,
    attempts: result.attempts,
    failed,
    stored,
    handled,
    interrupted: result.interrupted,
    tenants: result.tenants,
  };
}

export async function syncAllMailboxes(limit = 500) {
  const replies = await retryInbound();
  const { mailboxes, failed, stored, handled } = await syncDueInboxes(limit);
  return { mailboxes, failed: failed + replies.failed, stored, handled: handled + replies.handled };
}
