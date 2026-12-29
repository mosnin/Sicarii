// Conversations (Card 0020, gap rows 17, 22): the views over synced mail and
// the Outbox. userId-first, every query tenant-scoped. Hand back / close /
// reopen are human actions (REST only, never an MCP tool).

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";

export const CONVERSATION_FILTERS = ["needs_you", "replies", "awaiting", "all"] as const;
export type ConversationFilter = (typeof CONVERSATION_FILTERS)[number];

const NOT_REPLIES = ["bounce", "auto_reply", "form_lead"];

const contactSelect = { id: true, name: true, email: true, company: true, status: true, entityId: true } as const;

function clamp(limit?: number, max = 200): number {
  return Math.min(Math.max(Math.trunc(limit ?? 50), 1), max);
}

export interface ConversationRow {
  contactId: string | null;
  contact: { id: string; name: string | null; email: string | null; company: string | null; status: string } | null;
  lastMessage: { id: string; direction: string; from: string; subject: string | null; excerpt: string; at: Date; intent: string | null; intentReason: string | null };
  needsHuman: boolean;
  state: string;
}

function excerpt(body: string | null | undefined): string {
  return (body ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
}

/** Latest message per conversation (contact, or sender when unmatched). */
function latestPerConversation<T extends { contactId: string | null; fromAddr: string }>(rows: T[], limit: number): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of rows) {
    const key = r.contactId ?? `addr:${r.fromAddr}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

async function attachContacts(userId: string, contactIds: string[]) {
  const ids = [...new Set(contactIds)];
  if (ids.length === 0) return new Map<string, { id: string; name: string | null; email: string | null; company: string | null; status: string }>();
  const contacts = await prisma.contact.findMany({ where: { userId, id: { in: ids } }, select: contactSelect });
  return new Map(contacts.map((c) => [c.id, c]));
}

export async function listConversations(userId: string, input: { filter?: ConversationFilter; limit?: number } = {}): Promise<ConversationRow[]> {
  const filter = input.filter ?? "needs_you";
  const limit = clamp(input.limit);
  if (filter === "awaiting") return listAwaitingReply(userId, { limit });

  const where =
    filter === "needs_you"
      ? { userId, direction: "INBOUND" as const, needsHuman: true, conversationState: "open" }
      : filter === "replies"
        ? { userId, direction: "INBOUND" as const, contactId: { not: null }, intent: { notIn: NOT_REPLIES } }
        : { userId };
  const rows = await prisma.mailMessage.findMany({
    where,
    orderBy: { receivedAt: "desc" },
    take: limit * 4,
    select: { id: true, contactId: true, direction: true, fromAddr: true, subject: true, body: true, receivedAt: true, intent: true, intentReason: true, needsHuman: true, conversationState: true },
  });
  const latest = latestPerConversation(rows, limit);
  const contacts = await attachContacts(userId, latest.map((r) => r.contactId).filter((x): x is string => !!x));
  return latest.map((r) => ({
    contactId: r.contactId,
    contact: r.contactId ? (contacts.get(r.contactId) ?? null) : null,
    lastMessage: { id: r.id, direction: r.direction, from: r.fromAddr, subject: r.subject, excerpt: excerpt(r.body), at: r.receivedAt, intent: r.intent, intentReason: r.intentReason },
    needsHuman: r.needsHuman,
    state: r.conversationState,
  }));
}

/**
 * Sent threads with no answer: contacts whose latest SENT email has no
 * inbound message after it in the same thread (or from them at all, when the
 * thread id is unknown).
 */
export async function listAwaitingReply(userId: string, input: { limit?: number } = {}): Promise<ConversationRow[]> {
  const limit = clamp(input.limit);
  const sent = await prisma.outboundEmail.findMany({
    where: { userId, status: "SENT", sentAt: { not: null } },
    orderBy: { sentAt: "desc" },
    take: 1000,
    select: { id: true, contactId: true, toAddr: true, subject: true, body: true, sentAt: true, threadId: true },
  });
  const latestByContact = new Map<string, (typeof sent)[number]>();
  for (const s of sent) if (!latestByContact.has(s.contactId)) latestByContact.set(s.contactId, s);
  const candidates = [...latestByContact.values()];
  if (candidates.length === 0) return [];
  const oldest = candidates.reduce((min, s) => (s.sentAt! < min ? s.sentAt! : min), candidates[0].sentAt!);
  const inbound = await prisma.mailMessage.findMany({
    where: { userId, direction: "INBOUND", contactId: { in: candidates.map((c) => c.contactId) }, receivedAt: { gt: oldest } },
    select: { contactId: true, threadId: true, receivedAt: true, intent: true },
  });
  const answered = (s: (typeof sent)[number]) =>
    inbound.some(
      (m) =>
        m.contactId === s.contactId &&
        m.receivedAt > s.sentAt! &&
        !["bounce", "auto_reply", "ooo"].includes(m.intent ?? "") &&
        (!s.threadId || !m.threadId || m.threadId === s.threadId),
    );
  const waiting = candidates.filter((s) => !answered(s)).slice(0, limit);
  const contacts = await attachContacts(userId, waiting.map((w) => w.contactId));
  return waiting.map((w) => ({
    contactId: w.contactId,
    contact: contacts.get(w.contactId) ?? null,
    lastMessage: { id: w.id, direction: "OUTBOUND", from: "you", subject: w.subject, excerpt: excerpt(w.body), at: w.sentAt!, intent: null, intentReason: null },
    needsHuman: false,
    state: "awaiting",
  }));
}

export interface ThreadItem {
  id: string;
  source: "outbox" | "mailbox";
  direction: "INBOUND" | "OUTBOUND";
  kind?: string;
  status?: string;
  from: string | null;
  to: string | null;
  subject: string | null;
  body: string;
  at: Date;
  intent?: string | null;
  intentReason?: string | null;
  optOutRule?: string | null;
  optOutMatch?: string | null;
}

/** One conversation: Outbox emails and synced mail, merged oldest first. */
export async function getConversation(userId: string, contactId: string) {
  const contact = await prisma.contact.findFirst({ where: { id: contactId, userId }, select: contactSelect });
  if (!contact) throw new OpError("Contact not found", 404);
  const [outbox, mail] = await Promise.all([
    prisma.outboundEmail.findMany({
      where: { userId, contactId },
      orderBy: { createdAt: "asc" },
      take: 200,
      select: { id: true, kind: true, status: true, toAddr: true, subject: true, body: true, createdAt: true, sentAt: true, providerMessageId: true },
    }),
    prisma.mailMessage.findMany({
      where: { userId, contactId },
      orderBy: { receivedAt: "asc" },
      take: 300,
      select: {
        id: true, direction: true, providerMessageId: true, fromAddr: true, toAddr: true, subject: true, body: true, receivedAt: true,
        intent: true, intentReason: true, optOutRule: true, optOutMatch: true, needsHuman: true, conversationState: true,
      },
    }),
  ]);
  // A sent-folder copy of an Outbox email shows once (the Outbox row).
  const sentIds = new Set(outbox.map((o) => o.providerMessageId).filter(Boolean));
  const items: ThreadItem[] = [
    ...outbox.map((o) => ({
      id: o.id, source: "outbox" as const, direction: "OUTBOUND" as const, kind: o.kind, status: o.status,
      from: null, to: o.toAddr, subject: o.subject, body: o.body, at: o.sentAt ?? o.createdAt,
    })),
    ...mail
      .filter((m) => !(m.direction === "OUTBOUND" && sentIds.has(m.providerMessageId)))
      .map((m) => ({
        id: m.id, source: "mailbox" as const, direction: m.direction, from: m.fromAddr, to: m.toAddr, subject: m.subject, body: m.body ?? "",
        at: m.receivedAt, intent: m.intent, intentReason: m.intentReason, optOutRule: m.optOutRule, optOutMatch: m.optOutMatch,
      })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  const lastInbound = [...mail].reverse().find((m) => m.direction === "INBOUND");
  return {
    contact,
    state: lastInbound?.conversationState ?? "open",
    needsHuman: mail.some((m) => m.direction === "INBOUND" && m.needsHuman && m.conversationState === "open"),
    items,
  };
}

export const CONVERSATION_ACTIONS = ["hand_back", "close", "reopen"] as const;
export type ConversationAction = (typeof CONVERSATION_ACTIONS)[number];

/** HUMAN ONLY. hand_back: Scalar takes over again; close: done; reopen: back in "Needs you". */
export async function setConversationState(userId: string, contactId: string, action: ConversationAction) {
  const contact = await prisma.contact.findFirst({ where: { id: contactId, userId }, select: { id: true } });
  if (!contact) throw new OpError("Contact not found", 404);
  if (!CONVERSATION_ACTIONS.includes(action)) throw new OpError("action must be hand_back, close or reopen", 400);
  if (action === "reopen") {
    await prisma.mailMessage.updateMany({ where: { userId, contactId, direction: "INBOUND" }, data: { conversationState: "open" } });
    const last = await prisma.mailMessage.findFirst({ where: { userId, contactId, direction: "INBOUND" }, orderBy: { receivedAt: "desc" }, select: { id: true } });
    if (last) await prisma.mailMessage.update({ where: { id: last.id }, data: { needsHuman: true } });
  } else {
    await prisma.mailMessage.updateMany({
      where: { userId, contactId, direction: "INBOUND" },
      data: { conversationState: action === "close" ? "closed" : "handed_back", needsHuman: false },
    });
  }
  return { contactId, state: action === "reopen" ? "open" : action === "close" ? "closed" : "handed_back" };
}

/** The newest inbound message in a conversation (what a drafted reply answers). */
export async function latestInboundMessageId(userId: string, contactId: string): Promise<string> {
  const contact = await prisma.contact.findFirst({ where: { id: contactId, userId }, select: { id: true } });
  if (!contact) throw new OpError("Contact not found", 404);
  const last = await prisma.mailMessage.findFirst({
    where: { userId, contactId, direction: "INBOUND", OR: [{ intent: null }, { intent: { notIn: ["bounce", "auto_reply"] } }] },
    orderBy: { receivedAt: "desc" },
    select: { id: true },
  });
  if (!last) throw new OpError("No reply from this contact to answer yet", 404);
  return last.id;
}
