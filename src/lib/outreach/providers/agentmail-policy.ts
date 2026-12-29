import type { Mailbox, OutboundEmail, Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { prisma } from "@/lib/prisma";
import { getDomain, getInbox } from "@/lib/sales/agentmail-api";
import { verifyIdentity } from "@/lib/sales/domain-provision";
import { connection } from "@/lib/sales/agentmail-account";
import { validPurchase } from "@/lib/sales/domain-store";
import { openJson } from "../secret-box";
import { normalizeEmail } from "../suppression";
import type { OutgoingMessage } from "./types";

type Tx = Prisma.TransactionClient;
type Link = { inbox: string; requestId?: string; domainId?: string; key?: string };
export const restricted =
  "AgentMail requires a verified request from the recipient. Review the conversation and sending policy.";

// https://www.agentmail.to/docs/knowledge-base/cold-outreach
// The kind on an agent's draft is never proof of consent.
export async function requestedReply(
  tx: Tx,
  box: Pick<Mailbox, "id" | "userId" | "email">,
  row: Pick<OutboundEmail, "id" | "kind" | "inReplyTo" | "contactId" | "toAddr" | "userId" | "threadId">,
) {
  if (row.kind !== "REPLY" || !row.inReplyTo || row.userId !== box.userId) return false;
  const inbound = await tx.mailMessage.findUnique({
    where: { mailboxId_providerMessageId: { mailboxId: box.id, providerMessageId: row.inReplyTo } },
    select: {
      userId: true,
      contactId: true,
      direction: true,
      senderDomainVerified: true,
      fromAddr: true,
      toAddr: true,
      intent: true,
      conversationState: true,
      optOutRule: true,
      threadId: true,
      receivedAt: true,
    },
  });
  if (
    !inbound ||
    inbound.userId !== box.userId ||
    inbound.direction !== "INBOUND" ||
    inbound.senderDomainVerified !== true ||
    inbound.contactId !== row.contactId ||
    !inbound.toAddr ||
    normalizeEmail(inbound.toAddr) !== normalizeEmail(box.email) ||
    normalizeEmail(inbound.fromAddr) !== normalizeEmail(row.toAddr) ||
    (row.threadId && row.threadId !== inbound.threadId) ||
    inbound.conversationState === "closed" ||
    inbound.optOutRule ||
    !["accepted_offer", "interested", "question", "other", "escalate"].includes(inbound.intent ?? "") ||
    inbound.receivedAt > new Date()
  )
    return false;
  const previous = await tx.outboundEmail.findFirst({
    where: {
      id: { not: row.id },
      userId: box.userId,
      mailboxId: box.id,
      contactId: row.contactId,
      inReplyTo: row.inReplyTo,
      status: { in: ["SENT", "MAYBE_SENT", "SENDING"] },
      sentAt: { not: null },
    },
    select: { id: true },
  });
  return !previous;
}

export async function resolveAgentMail(box: Mailbox, readOnly = false) {
  const { inbox, requestId, domainId, key: prior } = openJson<Link>(box.credentials);
  const domain = box.email.split("@")[1];
  if (!inbox || !domain) throw new OpError("Reconnect the original AgentMail inbox.", 409);
  const { key, tag } = await connection(prisma, box.userId);
  // Old records carried a duplicate sealed key. It cannot outlive the connection.
  if (!requestId && prior?.trim() !== key)
    throw new OpError("Review this older inbox after changing AgentMail.", 409);
  const remote = await getInbox(key, inbox);
  if (
    remote.inboxId !== inbox ||
    remote.email.toLowerCase() !== box.email ||
    (requestId && remote.clientId !== requestId) ||
    (remote.status && remote.status.toLowerCase() !== "active")
  )
    throw new OpError("AgentMail no longer confirms this inbox and address.", 409);
  if (!readOnly && !verifyIdentity(await getDomain(key, domainId ?? domain), domain, domainId))
    throw new OpError("Verify the AgentMail DNS records before sending.", 409);
  const current = await connection(prisma, box.userId);
  if (current.tag !== tag) throw new OpError("AgentMail changed during verification.", 409);
  return { key, inbox, tag };
}

// The transport receives only a dispatch reference. Recheck after provider
// reads so a pause, key change, suppression or disconnection wins the race.
export async function authorizeAgentMail(box: Mailbox, msg: OutgoingMessage, tag: string) {
  if (!msg.outboundId || box.email !== msg.from.email || !msg.inReplyTo) throw new OpError(restricted, 409);
  const userId = box.userId;
  return prisma.$transaction(async (tx) => {
    const [binding] = await tx.$queryRaw<
      { endedAt: Date | null; issuer: string }[]
    >`SELECT "endedAt",issuer FROM admetos_workspaces WHERE "workspaceId"=${userId} FOR SHARE`;
    if (
      !binding ||
      binding.endedAt ||
      binding.issuer !== process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "")
    )
      throw new OpError("Admetos workspace unavailable.", 403);
    const active = await tx.mailbox.findFirst({
      where: {
        id: box.id,
        userId,
        status: "ACTIVE",
        provider: "AGENTMAIL",
        email: box.email,
        updatedAt: box.updatedAt,
      },
      select: { id: true },
    });
    const row = await tx.outboundEmail.findFirst({
      where: {
        id: msg.outboundId,
        userId,
        mailboxId: box.id,
        status: "SENDING",
        sentAt: { not: null },
        toAddr: msg.to,
        subject: msg.subject,
        body: msg.text,
        inReplyTo: msg.inReplyTo,
      },
    });
    if (!row || !active || !(await requestedReply(tx, box, row))) throw new OpError(restricted, 409);
    if ((await connection(tx, userId)).tag !== tag)
      throw new OpError("Check the current AgentMail connection.", 409);
    const settings = await tx.outreachSettings.findUnique({
      where: { userId },
      select: { sendingPaused: true },
    });
    const email = normalizeEmail(row.toAddr);
    if (
      !settings ||
      settings.sendingPaused ||
      (await tx.suppression.findFirst({
        where: {
          userId,
          undoneAt: null,
          OR: [
            { kind: "EMAIL", value: email },
            { kind: "DOMAIN", value: email.split("@")[1] },
          ],
        },
        select: { id: true },
      }))
    )
      throw new OpError("This address or workspace is paused.", 409);
    await validPurchase(tx, { userId, actor: "system:send" }, box.email.split("@")[1]);
  });
}
