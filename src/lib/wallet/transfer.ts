import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { authorizeWork } from "@/lib/sales/authority";
import { account, activeTarget, changed, type Tx } from "./authority";
import { billing, type WalletTarget } from "./client";
import { balance, importOnce } from "./receipts";

type Person = { userId: string; actor: string };
const authorization = z
  .array(
    z
      .object({
        issuer: z.string().url(),
        orgId: z.string().min(1),
        userId: z.string().min(1),
        credits: z.number().int().min(0).max(2147483647),
        validUntil: z.string().datetime({ offset: true }),
      })
      .strict(),
  )
  .max(100);
// Local balances include promotional grants. Only the operator's exact,
// time-limited reconciliation record can open an import for a single org.
// The Admetos operator also has to admit the product during its window.
export function authorized(
  target: WalletTarget,
  userId: string,
  credits: number,
  raw = process.env.SCALAR_WALLET_IMPORTS,
) {
  if (!raw || raw.length > 64000) return false;
  try {
    const entries = authorization.parse(JSON.parse(raw));
    const match = entries.filter((e) => e.userId === userId || e.orgId === target.orgId);
    return (
      match.length === 1 &&
      match[0].userId === userId &&
      match[0].orgId === target.orgId &&
      match[0].issuer === target.issuer &&
      match[0].credits === credits &&
      Date.parse(match[0].validUntil) > Date.now()
    );
  } catch {
    return false;
  }
}
type Locked = Awaited<ReturnType<typeof account>>;
export function obstacle(u: Pick<Locked, "reservedCredits" | "stripeCustomerId" | "plan">, open: number) {
  if (u.stripeCustomerId || u.plan !== "free")
    return "Review the subscription and prepaid balance with the operator before transfer.";
  if (u.reservedCredits) return "Wait for all local reservations to settle.";
  if (open) return "Reconcile open purchases before switching wallets.";
  return null;
}
async function transferState(tx: Tx, c: Person, expected: number, check = true) {
  await authorizeWork(tx, c, true);
  const target = await activeTarget(tx, c.userId);
  const u = await account(tx, c.userId);
  if (u.creditsRemaining !== expected) throw changed();
  const transfer = await tx.salesWalletTransfer.findUnique({ where: { userId: c.userId } });
  if (
    transfer &&
    (target.issuer !== transfer.issuer || target.orgId !== transfer.orgId || transfer.credits !== expected)
  )
    throw changed();
  if (u.walletState === "shared") {
    if (!transfer?.migratedAt) throw changed();
    return { target, u, transfer };
  }
  if (check) {
    const count = await tx.salesFunding.count({ where: { userId: c.userId, closedAt: null } });
    const blocked = obstacle(u, count);
    if (blocked) throw new OpError(blocked, 409);
    if (!authorized(target, c.userId, expected))
      throw new OpError(
        "An operator must confirm this workspace and exact balance during the transfer window.",
        403,
      );
  }
  return { target, u, transfer };
}

export async function freeze(c: Person, expected: number) {
  const target = await prisma.$transaction(async (tx) => (await transferState(tx, c, expected)).target);
  await balance(billing(target), target.orgId);
  return prisma.$transaction(async (tx) => {
    const current = await transferState(tx, c, expected);
    if (target.issuer !== current.target.issuer || target.orgId !== current.target.orgId) throw changed();
    if (current.transfer) return current.transfer;
    if (current.u.walletState !== "local") throw changed();
    await tx.user.update({ where: { id: c.userId }, data: { walletState: "frozen" } });
    return tx.salesWalletTransfer.create({
      data: { ...target, userId: c.userId, approvedBy: c.actor, credits: expected },
    });
  });
}

export async function thaw(c: Person, expected: number) {
  return prisma.$transaction(async (tx) => {
    const { u, transfer } = await transferState(tx, c, expected, false);
    if (u.walletState !== "frozen" || !transfer || transfer.importStartedAt || transfer.migratedAt)
      throw changed();
    await tx.salesWalletTransfer.delete({ where: { userId: c.userId } });
    await tx.user.update({ where: { id: c.userId }, data: { walletState: "local" } });
  });
}

export async function migrate(c: Person, expected: number) {
  const { target, transfer } = await prisma.$transaction(async (tx) => {
    const snapshot = await transferState(tx, c, expected);
    if (snapshot.u.walletState === "shared") return snapshot;
    if (snapshot.u.walletState !== "frozen" || !snapshot.transfer) throw changed();
    if (!snapshot.transfer.importStartedAt)
      await tx.salesWalletTransfer.update({
        where: { userId: c.userId },
        data: { importStartedAt: new Date() },
      });
    return snapshot;
  });
  if (transfer?.migratedAt) return transfer;
  // From this point onward a request may have committed upstream. Reuse
  // the original idempotency key and never re-enable local debits.
  const api = billing(target);
  const ledgerId = expected ? await importOnce(api, target.orgId, c.userId, expected) : null;
  if (!expected) await balance(api, target.orgId);
  return prisma.$transaction(async (tx) => {
    const current = await transferState(tx, c, expected, false);
    if (
      target.issuer !== current.target.issuer ||
      target.orgId !== current.target.orgId ||
      !current.transfer?.importStartedAt ||
      current.u.reservedCredits
    )
      throw changed();
    if (current.transfer.migratedAt) {
      if (ledgerId !== current.transfer.ledgerId) throw changed();
      return current.transfer;
    }
    if (current.u.walletState !== "frozen") throw changed();
    await tx.user.update({ where: { id: c.userId }, data: { walletState: "shared" } });
    return tx.salesWalletTransfer.update({
      where: { userId: c.userId },
      data: { ledgerId, migratedAt: new Date() },
    });
  });
}
