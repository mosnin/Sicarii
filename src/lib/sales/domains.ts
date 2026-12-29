import { Prisma } from "@/generated/prisma/client";
import { domainQueues, mailboxQueue } from "./domain-queues";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { domain } from "./domain-orders";
import { registrarReady } from "./registrar";
import { fields, readAccess, lockDomain, transact, audit } from "./domain-store";
import { readSnapshot } from "./snapshot";
import { workAccess } from "./authority";
import { isSecretBoxConfigured } from "@/lib/outreach/secret-box";
import type { Caller } from "./work";

export { domain, purchase, buy, quote, checkRegistration } from "./domain-orders";
export { approveMailbox, dnsRecords, provision, reconcileInbox, withdrawApproval } from "./domain-provision";

export const listDescription =
  "Up to 50 mailbox requests, newest first. Use q for partial address and queue for review. At 50, use the last id as cursor.";
export const requestDescription =
  "Request one address. No purchase or sending. An admin controls the domain, cost and DNS.";
export const provisionDescription =
  "Create a paused AgentMail inbox for an exact request during its 24-hour approval. Requested replies only.";
export const request = z
  .object({
    domain,
    username: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9_-]{0,48}$/),
  })
  .strict();
export const page = z.object({
  queue: mailboxQueue.optional(),
  cursor: z.string().uuid().optional(),
  q: z
    .string()
    .trim()
    .max(254)
    .regex(/^[A-Za-z0-9@._-]+$/)
    .optional(),
});
export const byId = z.object({ id: z.string().uuid() });
export const receiptPage = z.object({
  id: z.string().uuid(),
  before: z.coerce.number().int().min(1).optional(),
});
export function requestDomain(c: Caller, input: z.infer<typeof request>) {
  const { domain, username } = request.parse(input);
  const address = username + "@" + domain;
  if (address.length > 254) throw new OpError("Address is too long.");
  return prisma.$transaction(async (tx) => {
    const { binding } = await workAccess(tx, c, { tool: "sales_request_mailbox" });
    if (!binding || binding.issuer !== process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, ""))
      throw new OpError("Original Admetos workspace unavailable.", 403);
    await lockDomain(tx, c, domain);
    const find = () =>
      tx.salesDomain.findUniqueOrThrow({
        where: { userId_address: { userId: c.userId, address } },
        select: fields,
      });
    const prior = await tx.salesDomain.findUnique({
      where: { userId_address: { userId: c.userId, address } },
      select: fields,
    });
    if (prior) return prior;
    const row = await tx.salesDomain.create({
      data: { userId: c.userId, address, domain, requestedBy: c.actor },
    });
    await audit(tx, c, row, "request");
    return find();
  });
}

export async function mailboxPage(c: Caller, filter: z.infer<typeof page> = {}, human = false) {
  return readSnapshot(async (tx) => {
    await readAccess(tx, c);
    const base = {
      userId: c.userId,
      ...(filter.q ? { address: { contains: filter.q.toLowerCase().replaceAll("_", "\\_") } } : {}),
    };
    const cursor = filter.cursor
      ? await tx.salesDomain.findFirst({
          where: { ...base, id: filter.cursor },
          select: { createdAt: true, id: true },
        })
      : null;
    if (filter.cursor && !cursor) throw new OpError("Invalid mailbox page.");
    const queue =
      filter.queue === "renewal"
        ? Prisma.sql`AND renewal`
        : filter.queue
          ? Prisma.sql`AND review=${filter.queue}`
          : Prisma.empty;
    type PublicRow = Prisma.SalesDomainGetPayload<{ select: typeof fields }> & { inbox: string | null };
    const rows = await tx.$queryRaw<PublicRow[]>`
      SELECT id, domain, address, state, "updatedAt", "createdAt", revision, "maxCents",
        "approvedUntil", "registrationStatus", "nextCheckAt", "registeredUntil", "autoRenew", inbox
      FROM (${domainQueues(c.userId, new Date())}) requests
      WHERE TRUE ${queue}
        ${filter.q ? Prisma.sql`AND position(${filter.q.toLowerCase()} in address)>0` : Prisma.empty}
        ${cursor ? Prisma.sql`AND ("createdAt",id)<(${cursor.createdAt},${cursor.id})` : Prisma.empty}
      ORDER BY "createdAt" DESC, id DESC LIMIT 51`;
    const visible = rows.slice(0, 50);
    const domains = visible.map(({ inbox, ...row }) =>
      row.state === "connected" ? { ...row, inbox: inbox ?? "DISCONNECTED" } : row,
    );
    const settings = human
      ? await tx.user.findUnique({ where: { id: c.userId }, select: { agentMailApiKey: true } })
      : null;
    return {
      domains,
      next: rows.length > 50 ? visible.at(-1)?.id : null,
      ...(human
        ? {
            registrar: registrarReady(c.userId),
            agentMail: Boolean(settings?.agentMailApiKey) && isSecretBoxConfigured(),
          }
        : {}),
    };
  });
}

// Preserve the original tool's array shape. The last id is the page cursor.
export async function domains(c: Caller, filter: z.infer<typeof page> = {}) {
  return (await mailboxPage(c, filter)).domains;
}

export function domainHistory(c: Caller, filter: z.infer<typeof receiptPage>) {
  return transact(c, filter.id, true, async (tx, row) => {
    const list = await tx.salesDomainReceipt.findMany({
      where: {
        requestId: row.id,
        ...(filter.before !== undefined ? { revision: { lt: filter.before } } : {}),
      },
      orderBy: { revision: "desc" },
      take: 21,
      select: {
        action: true,
        state: true,
        registrationStatus: true,
        actor: true,
        maxCents: true,
        revision: true,
        createdAt: true,
      },
    });
    return {
      items: list.slice(0, 20).map(({ actor, ...item }) => ({
        ...item,
        by: actor === c.actor ? "You" : actor.startsWith("human:") ? "Team member" : "Agent",
      })),
      before: list.length > 20 ? list[19].revision : null,
    };
  });
}
