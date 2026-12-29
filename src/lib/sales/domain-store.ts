import type { Prisma, SalesDomain } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { prisma } from "@/lib/prisma";
import { authorizedOrg } from "./research-ledger";
import { workAccess } from "./authority";
import { audience } from "./live";
import type { Caller } from "./work";

export type Tx = Prisma.TransactionClient;
export type Order = SalesDomain;
export const changed = () =>
  new OpError("Mailbox request changed. Refresh the request before continuing.", 409);

export async function readAccess(tx: Tx, c: Caller) {
  const { binding } = await workAccess(tx, c, { tool: "sales_mailboxes" });
  if (!binding || binding.issuer !== process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, ""))
    throw new OpError("Original Admetos workspace unavailable.", 403);
}
export const fields = {
  id: true,
  domain: true,
  address: true,
  state: true,
  updatedAt: true,
  createdAt: true,
  revision: true,
  maxCents: true,
  approvedUntil: true,
  registrationStatus: true,
  nextCheckAt: true,
  registeredUntil: true,
  autoRenew: true,
} as const;

export async function orderFor(tx: Tx, c: Caller, id: string) {
  const row = await tx.salesDomain.findFirst({ where: { id, userId: c.userId } });
  if (!row) throw new OpError("Request not found.", 404);
  return row;
}

// Registrations belong to domains, even when a team requests several local parts.
// Serialize decisions across those addresses. No network request holds this lock.
export async function lockDomain(tx: Tx, c: Caller, domain: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"scalar:domain:" + c.userId + ":" + domain},0))`;
}
export async function transact<T>(
  c: Caller,
  id: string,
  admin: boolean,
  fn: (tx: Tx, row: Order, orgId: string) => Promise<T>,
) {
  return prisma.$transaction(
    async (tx) => {
      const initial = await orderFor(tx, c, id);
      const orgId = await authorizedOrg(tx, c, admin);
      await lockDomain(tx, c, initial.domain);
      const row = await orderFor(tx, c, id);
      if (row.domain !== initial.domain || row.address !== initial.address) throw changed();
      return fn(tx, row, orgId);
    },
    { maxWait: 5000, timeout: 10000 },
  );
}

export async function audit(tx: Tx, c: Caller, row: Order, action: string) {
  await tx.salesDomainReceipt.create({
    data: {
      requestId: row.id,
      revision: row.revision,
      actor: c.actor,
      state: row.state,
      action,
      registrationStatus: row.registrationStatus,
      maxCents: row.maxCents,
    },
  });
  if (process.env.SCALAR_LIVE_POSTGRES_URL)
    await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(c.userId)})`;
}

export async function transition(
  tx: Tx,
  c: Caller,
  row: Order,
  action: string,
  changes: Pick<
    Prisma.SalesDomainUpdateManyMutationInput,
    | "state"
    | "approvedBy"
    | "approvedUntil"
    | "providerDomainId"
    | "providerKeyTag"
    | "maxCents"
    | "registrationStatus"
    | "nextCheckAt"
    | "statusChecks"
    | "registeredUntil"
    | "autoRenew"
    | "provisionStartedAt"
  > & { state: string },
) {
  const saved = await tx.salesDomain.update({
    where: { id: row.id, userId: c.userId, revision: row.revision },
    data: { ...changes, revision: { increment: 1 } },
  });
  await audit(tx, c, saved, action);
  return saved;
}

export async function validPurchase(tx: Tx, c: Caller, domain: string) {
  const existing = await tx.salesDomain.findMany({
    where: { userId: c.userId, domain, maxCents: { not: null } },
    select: { registrationStatus: true, registeredUntil: true },
    take: 2,
  });
  if (
    existing.length &&
    (existing.length !== 1 ||
      existing[0].registrationStatus !== "succeeded" ||
      !existing[0].registeredUntil ||
      existing[0].registeredUntil <= new Date())
  )
    throw new OpError("Confirm this domain's registration in Cloudflare before connecting an address.", 409);
}
