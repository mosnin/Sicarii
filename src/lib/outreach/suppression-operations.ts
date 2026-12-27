// The never-email list as an ops layer (Card 0020, gap rows 16, 19, 20), plus
// the "stop mailing these people" helpers every stop path shares (opt-out,
// bounce, reply, booking). userId-first, ownership checked, OpError on misuse.
//
// One-way by design: agents and every automated path may only ADD to the list.
// undoSuppression is the single way back, and it is called only from the
// human-session REST route (src/app/api/outreach/suppressions/route.ts).

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import type { Prisma, OutboundKind, OutboundStatus, SuppressionKind } from "@/generated/prisma/client";
import { suppress, normalizeEmail } from "@/lib/outreach/suppression";
import { emitEvent } from "@/lib/outreach/events";

/* ------------------------------ Stop helpers ----------------------------- */

export const QUEUED_STATUSES: OutboundStatus[] = ["PENDING_APPROVAL", "APPROVED", "HELD"];
export const SEQUENCE_KINDS: OutboundKind[] = ["COLD", "FOLLOW_UP", "BREAKUP"];

// A claim is still reversible until the provider reservation is recorded.
export const reversible={
  OR:[{status:{in:QUEUED_STATUSES}},{status:"SENDING",sentAt:null}],
} satisfies Prisma.OutboundEmailWhereInput;
export const cancellation=(reason:string)=>({
  status:"CANCELLED" as const,error:reason.slice(0,500),claimedAt:null,approvedBy:null,approvedAt:null,approvalStamp:null,
  reviewRevision:{increment:1},
});

/** Cancel queued outbound for these contacts. */
export async function cancelQueuedOutbound(
  userId: string,
  contactIds: string[],
  opts: { kinds?: OutboundKind[]; reason: string },
): Promise<number> {
  if (contactIds.length === 0) return 0;
  const { count } = await prisma.outboundEmail.updateMany({
    where: {
      userId,
      contactId: { in: contactIds },
      ...reversible,
      ...(opts.kinds ? { kind: { in: opts.kinds } } : {}),
    },
    data: cancellation(opts.reason),
  });
  return count;
}

/** Stop every ACTIVE enrollment for these contacts. */
export async function stopEnrollments(userId: string, contactIds: string[], stopReason: string): Promise<number> {
  if (contactIds.length === 0) return 0;
  const { count } = await prisma.campaignEnrollment.updateMany({
    where: { userId, contactId: { in: contactIds }, status: "ACTIVE" },
    data: { status: "STOPPED", stopReason, nextDueAt: null },
  });
  return count;
}

/** An opt-out: never email this address again, stop and cancel everything queued. */
export async function recordOptOut(
  userId: string,
  input: { email: string; contactId?: string | null; rule: string; matched: string; sourceMessageId?: string | null },
): Promise<void> {
  const email = normalizeEmail(input.email);
  await suppress(userId, {
    kind: "EMAIL",
    value: email,
    reason: "opt_out",
    rule: input.rule,
    matched: input.matched.slice(0, 300),
    sourceMessageId: input.sourceMessageId ?? null,
  });
  const contacts = await prisma.contact.findMany({
    where: { userId, OR: [{ email: { equals: email, mode: "insensitive" } }, ...(input.contactId ? [{ id: input.contactId }] : [])] },
    select: { id: true },
  });
  const ids = contacts.map((c) => c.id);
  await stopEnrollments(userId, ids, "opt_out");
  await cancelQueuedOutbound(userId, ids, { reason: "Cancelled: this person opted out" });
  await emitEvent(userId, "opt_out.recorded", { email, contactIds: ids, rule: input.rule, matched: input.matched, sourceMessageId: input.sourceMessageId ?? null });
}

/** A hard bounce: mark invalid, suppress, stop, cancel. */
export async function recordHardBounce(
  userId: string,
  input: { email: string; contactIds: string[]; code: string | null; sourceMessageId: string },
): Promise<void> {
  await suppress(userId, {
    kind: "EMAIL",
    value: input.email,
    reason: "bounce",
    rule: input.code ? `dsn ${input.code}` : "dsn",
    matched: input.email,
    sourceMessageId: input.sourceMessageId,
  });
  if (input.contactIds.length === 0) return;
  await prisma.contact.updateMany({
    where: { userId, id: { in: input.contactIds } },
    data: { emailStatus: "invalid", emailCheckedAt: new Date() },
  });
  await stopEnrollments(userId, input.contactIds, "bounce");
  await cancelQueuedOutbound(userId, input.contactIds, { reason: "Cancelled: the address bounced" });
}

/* ------------------------------- The list -------------------------------- */

const KINDS: SuppressionKind[] = ["EMAIL", "DOMAIN", "PHONE"];
const EMAIL_SHAPE = /^[^\s@]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const DOMAIN_SHAPE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const PHONE_SHAPE = /^\+[1-9]\d{6,14}$/;

/** Validate and normalize one entry; throws OpError 400 on a bad value. */
export function normalizeSuppressionValue(kind: SuppressionKind, raw: string): string {
  const v = raw.trim().toLowerCase();
  if (kind === "EMAIL") {
    if (!EMAIL_SHAPE.test(v)) throw new OpError(`Not an email address: ${raw.slice(0, 100)}`, 400);
    return v;
  }
  if (kind === "DOMAIN") {
    const d = v.replace(/^@/, "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    if (!DOMAIN_SHAPE.test(d)) throw new OpError(`Not a domain: ${raw.slice(0, 100)}`, 400);
    return d;
  }
  const p = v.replace(/[\s().-]/g, "");
  if (!PHONE_SHAPE.test(p)) throw new OpError(`Not an E.164 phone number (like +14155550123): ${raw.slice(0, 100)}`, 400);
  return p;
}

/** Guess the kind of a bare value (CSV import, agent input without a kind). */
export function inferKind(raw: string): SuppressionKind {
  const v = raw.trim();
  if (v.includes("@") && !v.startsWith("@")) return "EMAIL";
  if (/^\+?[\d\s().-]{7,}$/.test(v)) return "PHONE";
  return "DOMAIN";
}

export async function listSuppressions(
  userId: string,
  input: { query?: string; kind?: SuppressionKind; includeUndone?: boolean; limit?: number } = {},
) {
  const take = Math.min(Math.max(Math.trunc(input.limit ?? 100), 1), 500);
  return prisma.suppression.findMany({
    where: {
      userId,
      ...(input.includeUndone ? {} : { undoneAt: null }),
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.query ? { value: { contains: input.query.trim().toLowerCase() } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take,
    select: { id: true, kind: true, value: true, reason: true, rule: true, matched: true, sourceMessageId: true, undoneAt: true, createdAt: true },
  });
}

/** Add to the never-email list. Allowed for agents and humans alike. */
export async function addSuppression(
  userId: string,
  input: { kind?: SuppressionKind; value: string; reason?: string; note?: string | null },
) {
  const kind = input.kind ?? inferKind(input.value);
  if (!KINDS.includes(kind)) throw new OpError("kind must be EMAIL, DOMAIN or PHONE", 400);
  const value = normalizeSuppressionValue(kind, input.value);
  const reason = input.reason && ["manual", "complaint", "import"].includes(input.reason) ? input.reason : "manual";
  const row = await suppress(userId, { kind, value, reason, rule: reason, matched: input.note?.slice(0, 300) ?? null });
  // Match in PostgreSQL. Do not build an array of ids or drop the tail
  // of a large company. Also cancel the old address after a CRM edit.
  if(kind!=="PHONE"){
    const email=kind==="EMAIL"?{equals:value,mode:"insensitive" as const}:{endsWith:"@"+value,mode:"insensitive" as const};
    const contact={is:{userId,email}};
    await prisma.campaignEnrollment.updateMany({
      where:{userId,status:"ACTIVE",contact},data:{status:"STOPPED",stopReason:"manual",nextDueAt:null},
    });
    await prisma.outboundEmail.updateMany({
      where:{userId,AND:[reversible,{OR:[{contact},{toAddr:email}]}]},
      data:cancellation("Cancelled because the recipient is on the never-email list."),
    });
  }
  return row;
}

/** Undo a suppression. HUMAN ONLY: called from the session-gated REST route. */
export async function undoSuppression(userId: string, id: string) {
  const row = await prisma.suppression.findUnique({ where: { id } });
  if (!row || row.userId !== userId) throw new OpError("Suppression not found", 404);
  if (row.undoneAt) return row;
  return prisma.suppression.update({ where: { id }, data: { undoneAt: new Date() } });
}

/** The "Why?" view: which rule fired, on which words, in which message. */
export async function explainSuppression(userId: string, id: string) {
  const row = await prisma.suppression.findUnique({ where: { id } });
  if (!row || row.userId !== userId) throw new OpError("Suppression not found", 404);
  let source: { id: string; fromAddr: string; subject: string | null; receivedAt: Date; excerpt: string } | null = null;
  if (row.sourceMessageId) {
    const msg = await prisma.mailMessage.findFirst({
      where: { id: row.sourceMessageId, userId },
      select: { id: true, fromAddr: true, subject: true, receivedAt: true, body: true },
    });
    if (msg) source = { id: msg.id, fromAddr: msg.fromAddr, subject: msg.subject, receivedAt: msg.receivedAt, excerpt: excerptAround(msg.body ?? "", row.matched) };
  }
  return {
    id: row.id,
    kind: row.kind,
    value: row.value,
    reason: row.reason,
    rule: row.rule,
    matched: row.matched,
    createdAt: row.createdAt,
    undoneAt: row.undoneAt,
    source,
  };
}

/** Up to ~400 characters of the message around the matched words. */
export function excerptAround(body: string, matched: string | null): string {
  const text = body.replace(/\s+/g, " ").trim();
  if (!matched) return text.slice(0, 400);
  const at = text.toLowerCase().indexOf(matched.toLowerCase());
  if (at < 0) return text.slice(0, 400);
  const start = Math.max(0, at - 160);
  return `${start > 0 ? "..." : ""}${text.slice(start, at + matched.length + 200)}${at + matched.length + 200 < text.length ? "..." : ""}`;
}

/* --------------------------------- CSV ----------------------------------- */

function csvCell(v: string | null | undefined): string {
  const s = v ?? "";
  // Neutralize spreadsheet formulas and quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^\+\d+$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function exportSuppressionsCsv(userId: string): Promise<string> {
  const rows = await prisma.suppression.findMany({
    where: { userId, undoneAt: null },
    orderBy: { createdAt: "asc" },
    take: 100_000,
    select: { kind: true, value: true, reason: true, rule: true, createdAt: true },
  });
  const lines = ["kind,value,reason,rule,created_at"];
  for (const r of rows) lines.push([r.kind, r.value, r.reason, r.rule, r.createdAt.toISOString()].map(csvCell).join(","));
  return `${lines.join("\n")}\n`;
}

/** Split one CSV line, honoring double quotes. */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === "," || ch === ";" || ch === "\t") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim().replace(/^'/, ""));
}

export const MAX_IMPORT_ROWS = 10_000;

/** Import a CSV: either "kind,value[,reason]" with a header, or one value per line. */
export async function importSuppressionsCsv(userId: string, csv: string) {
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > MAX_IMPORT_ROWS + 1) throw new OpError(`At most ${MAX_IMPORT_ROWS} rows per import`, 413);
  let kindCol = -1;
  let valueCol = 0;
  const head = parseCsvLine(lines[0] ?? "").map((h) => h.toLowerCase());
  const hasHeader = head.some((h) => ["kind", "value", "email", "domain", "address", "phone"].includes(h));
  if (hasHeader) {
    kindCol = head.indexOf("kind");
    valueCol = Math.max(0, head.findIndex((h) => ["value", "email", "domain", "address", "phone"].includes(h)));
  }
  let added = 0;
  const errors: { line: number; error: string }[] = [];
  for (let i = hasHeader ? 1 : 0; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]);
    const value = cells[valueCol] ?? "";
    if (!value) continue;
    const given = kindCol >= 0 ? (cells[kindCol] ?? "").toUpperCase() : "";
    const kind = (KINDS as string[]).includes(given) ? (given as SuppressionKind) : inferKind(value);
    try {
      await suppress(userId, { kind, value: normalizeSuppressionValue(kind, value), reason: "import", rule: "import" });
      added++;
    } catch (e) {
      errors.push({ line: i + 1, error: e instanceof OpError ? e.message : "Could not add" });
    }
  }
  return { added, errors: errors.slice(0, 100), errorCount: errors.length };
}
