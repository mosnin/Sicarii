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

import { prisma } from "@/lib/prisma";
import { Prisma, type Mailbox } from "@/generated/prisma/client";
import { providerFor } from "@/lib/outreach/providers";
import type { FetchedMessage } from "@/lib/outreach/providers/types";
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
  const c = await prisma.contact.findFirst({
    where: { userId, email: { equals: addr, mode: "insensitive" } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return c?.id ?? null;
}

/** Store one fetched message. Returns the new row id, or null when it was already stored. */
export async function storeMessage(mailbox: Pick<Mailbox, "id" | "userId">, m: FetchedMessage): Promise<{ id: string; direction: "INBOUND" | "OUTBOUND" } | null> {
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
function checkpoint(mailbox:Mailbox) {
  return { id:mailbox.id, userId:mailbox.userId, provider:mailbox.provider, email:mailbox.email,
    syncCursor:mailbox.syncCursor, lastSyncedAt:mailbox.lastSyncedAt, readFailures:mailbox.readFailures,
    status:mailbox.status };
}
async function markReadFailure(mailbox: Mailbox, reason: string, immediate=false): Promise<void> {
  const failures = Math.max(mailbox.readFailures+1,immediate ? READ_FAILURE_LIMIT : 0);
  await getOutreachSettings(mailbox.userId);
  await prisma.$transaction(async tx=>{
    const result=await tx.mailbox.updateMany({
      where:checkpoint(mailbox),
      data:{readFailures:failures, ...(failures>=READ_FAILURE_LIMIT?{statusReason:UNREADABLE_PREFIX+reason}:{})},
    });
    if(!result.count || failures<READ_FAILURE_LIMIT) return;
    // Do not overwrite a human pause or another inbox hold.
    await tx.outreachSettings.updateMany({
      where: { userId: mailbox.userId, sendingPaused: false },
      data: { sendingPaused: true, sendingPausedReason: holdReason(mailbox.id), sendingPausedAt: new Date() },
    });
  });
}

async function markReadSuccess(mailbox: Mailbox, cursor: string | null): Promise<void> {
  await prisma.$transaction(async tx=>{
    const result=await tx.mailbox.updateMany({
      where:checkpoint(mailbox),
      data:{
        syncCursor: cursor ?? mailbox.syncCursor,
        lastSyncedAt: new Date(),
        readFailures: 0,
        ...(mailbox.statusReason?.startsWith(UNREADABLE_PREFIX) ? { statusReason: null } : {}),
      },
    });
    if(!result.count) return;
    // Carry the hold over if a different active inbox still cannot sync.
    const own = await tx.$queryRaw<{userId:string}[]>`SELECT "userId" FROM outreach_settings
      WHERE "userId"=${mailbox.userId} AND "sendingPaused" AND "sendingPausedReason"=${holdReason(mailbox.id)} FOR UPDATE`;
    if(!own.length) return;
    const other = await tx.mailbox.findFirst({
      where:{userId:mailbox.userId,status:"ACTIVE",readFailures:{gte:READ_FAILURE_LIMIT}},
      select:{id:true},orderBy:{id:"asc"},
    });
    await tx.outreachSettings.updateMany({
      where:{userId:mailbox.userId,sendingPaused:true,sendingPausedReason:holdReason(mailbox.id)},
      data: other?{sendingPausedReason:holdReason(other.id)}:{sendingPaused:false,sendingPausedReason:null,sendingPausedAt:null},
    });
  });
}

export interface SyncResult {
  mailboxId: string;
  ok: boolean;
  stored: number;
  handled: number;
  error?: string;
}

/** Sync one mailbox and handle its new inbound mail. Never throws. */
export async function syncMailbox(mailbox: Mailbox): Promise<SyncResult> {
  let fetched;
  try {
    fetched = await providerFor(mailbox).fetchSince(mailbox, mailbox.syncCursor);
  } catch {
    const error = "Could not retrieve this inbox. Check the provider connection.";
    await markReadFailure(mailbox, error).catch(() => console.error("[inbox-sync] failure bookkeeping failed"));
    return { mailboxId: mailbox.id, ok: false, stored: 0, handled: 0, error };
  }
  let failed=false;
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
  const error="A message could not be stored. The next sync will replay this page.";
  if (failed) await markReadFailure(mailbox,error,true);
  else await markReadSuccess(mailbox, fetched.cursor);
  let handled = 0;
  for (const id of fresh) {
    try {
      await handleInboundMessage(mailbox.userId, id);
      handled++;
    } catch (e) {
      console.error("[inbox-sync] reply handler failed", id, e instanceof Error ? e.message : e);
    }
  }
  return { mailboxId: mailbox.id, ok: !failed, stored, handled, ...(failed ? {error} : {}) };
}

/** Retry inbound rows the handler never finished (crash, timeout). */
export async function handleLeftovers(limit = 100): Promise<number> {
  const rows = await prisma.mailMessage.findMany({
    where: {
      direction: "INBOUND",
      intent: null,
      createdAt: { gte: new Date(Date.now() - 2 * 86_400_000) },
      OR: [{ handledAt: null }, { handledAt: { lt: new Date(Date.now() - 15 * 60_000) } }],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true, userId: true },
  });
  let n = 0;
  for (const r of rows) {
    try {
      await handleInboundMessage(r.userId, r.id);
      n++;
    } catch (e) {
      console.error("[inbox-sync] leftover handling failed", r.id, e instanceof Error ? e.message : e);
    }
  }
  return n;
}

/** One pass over every ACTIVE mailbox. */
export async function syncAllMailboxes(limit = 500): Promise<{ mailboxes: number; failed: number; stored: number; handled: number }> {
  const boxes = await prisma.mailbox.findMany({
    where: { status: "ACTIVE" },
    orderBy: [{ lastSyncedAt: { sort: "asc", nulls: "first" } }],
    take: limit,
  });
  let failed = 0;
  let stored = 0;
  let handled = 0;
  for (const b of boxes) {
    const r = await syncMailbox(b);
    if (!r.ok) failed++;
    stored += r.stored;
    handled += r.handled;
  }
  handled += await handleLeftovers();
  return { mailboxes: boxes.length, failed, stored, handled };
}
