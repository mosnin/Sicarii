import type { SalesMeter } from "@/generated/prisma/client";
import { authorizeWork } from "@/lib/sales/authority";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { account, actorFor, attribution, changed, chargeAuthority, paused, type Tx } from "./authority";
import { currentAllocation, hash, principal, type Principal } from "./context";
import { validity } from "./receipts";

export const exhausted = () =>
  new OpError("Out of credits. Review available funds and pending reservations.", 402);
export const closed = () =>
  new OpError("This charge is already recorded or under review. Check its receipt before continuing.", 409);
export const capped = () =>
  new OpError("The plan is paused, the window changed or the allocation is full.", 409);
export type Reservation = {
  userId: string;
  action: string;
  price: number;
  ceiling: number;
  requestKey?: string;
};

async function plan(tx: Tx, userId: string) {
  const a = currentAllocation();
  if (!a) return null;
  const owner = await tx.autopilotPlan.findFirst({
    where: { id: a.planId, userId },
    select: { approvedById: true },
  });
  if (!owner?.approvedById) throw capped();
  await authorizeWork(tx, { userId, actor: "human:" + owner.approvedById }, true);
  const [row] = await tx.$queryRaw<{ windowStart: Date | null }[]>`
    SELECT "windowStart" FROM autopilot_plans WHERE id=${a.planId} AND "userId"=${userId}
      AND status='active' AND "approvedAt" IS NOT NULL AND "approvedById"=${owner.approvedById} FOR SHARE`;
  if (
    !row?.windowStart ||
    (a.windowStart !== undefined && a.windowStart?.getTime() !== row.windowStart.getTime())
  )
    throw capped();
  return a;
}

async function reserveAllocation(tx: Tx, a: Awaited<ReturnType<typeof plan>>, ceiling: number) {
  if (!a) return null;
  const [allocation] = await tx.$queryRaw<{ id: string }[]>`
    UPDATE autopilot_allocations SET held=held+${ceiling},"updatedAt"=now()
      WHERE "planId"=${a.planId} AND category=${a.category}::"AutopilotCategory"
        AND allocated-spent-held>=${ceiling} RETURNING id`;
  if (!allocation) throw capped();
  return allocation.id;
}

async function settleAllocation(tx: Tx, m: SalesMeter, actual: number) {
  if (!m.allocationId) return;
  if (
    (await tx.$executeRaw`
    UPDATE autopilot_allocations SET held=held-${m.ceiling},spent=spent+${actual},"updatedAt"=now()
    WHERE id=${m.allocationId} AND held>=${m.ceiling} AND allocated-spent>=${actual}`) !== 1
  )
    throw changed();
}

// Lock the workspace's live mapping before its account. Admission, migration,
// ledger writes and the scheduler use the same order. No network I/O under lock.
export async function prepare({ userId, action, price, ceiling, requestKey }: Reservation) {
  const wallet = await prisma.user.findUnique({ where: { id: userId }, select: { walletState: true } });
  if (!wallet) throw new OpError("Workspace unavailable.", 404);
  if (wallet.walletState !== "local" && wallet.walletState !== "shared") throw paused();
  const remote = wallet.walletState === "shared";
  const p = remote ? await actorFor(userId) : principal(userId);
  const requestHash = requestKey ? hash(userId, requestKey) : null;
  return prisma.$transaction(async (tx) => {
    const target = remote ? await chargeAuthority(tx, userId, p!) : null;
    const approved = await plan(tx, userId);
    const user = await account(tx, userId);
    if (user.walletState !== wallet.walletState) throw changed();
    // A draft or enrollment step can be retried after a verified zero charge.
    // Keep the historical receipt and detach its key. Never supersede a
    // live call, failed capture, paid draft or an ambiguous provider result.
    if (action === "email_draft" && requestHash && (requestKey?.startsWith("enrollment:")||requestKey?.startsWith("one-off:"))) {
      await tx.salesMeter.updateMany({
        where: { userId, action, requestHash, state: { in: ["released", "unstarted"] } },
        data: { requestHash: null },
      });
    }
    if (
      requestHash &&
      (await tx.salesMeter.findUnique({ where: { userId_requestHash: { userId, requestHash } } }))
    )
      throw closed();
    if (!remote) {
      if (user.creditsRemaining - user.reservedCredits < ceiling) throw exhausted();
      await tx.user.update({ where: { id: userId }, data: { reservedCredits: { increment: ceiling } } });
    }
    const allocationId = await reserveAllocation(tx, approved, ceiling);
    const meter = await tx.salesMeter.create({
      data: {
        userId,
        ...target,
        ...attribution(userId, p),
        action,
        price,
        ceiling,
        allocationId,
        requestHash,
        state: remote ? "placing" : "held",
        expiresAt: new Date(Date.now() + validity * 1000),
      },
    });
    return { meter, target, p };
  });
}

export async function recordHold(m: SalesMeter, held: { holdId: string; expiresAt: Date }, p: Principal) {
  // Store the hold even on loss of access. The settlement job then knows
  // exactly which reservation to release.
  const updated = await prisma.salesMeter.updateMany({
    where: { id: m.id, state: "placing", expiresAt: { gt: new Date() } },
    data: { ...held, state: "held" },
  });
  if (updated.count !== 1) throw closed();
  await prisma.$transaction(async (tx) => {
    const target = await chargeAuthority(tx, m.userId, p);
    if (m.orgId !== target.orgId || m.issuer !== target.issuer) throw changed();
    await plan(tx, m.userId);
  });
  return { ...m, ...held, state: "held" };
}

export async function stopPlacement(m: SalesMeter, declined: boolean) {
  await prisma.$transaction(async (tx) => {
    const updated = await tx.salesMeter.updateMany({
      where: { id: m.id, state: "placing" },
      data: { state: declined ? "declined" : "unconfirmed", ...(declined ? { requestHash: null } : {}) },
    });
    if (updated.count === 1) await settleAllocation(tx, m, 0);
  });
}

export async function settleLocal(m: SalesMeter, units: number, ref?: string) {
  return prisma.$transaction(async (tx) => {
    const user = await account(tx, m.userId);
    if (user.walletState !== "local" || user.reservedCredits < m.ceiling) throw changed();
    const total = units * m.price;
    if (user.creditsRemaining < total || total > m.ceiling || total < 0) throw changed();
    const updated = await tx.salesMeter.updateMany({
      where: { id: m.id, state: "held", orgId: null, ...(units ? { expiresAt: { gt: new Date() } } : {}) },
      data: { state: units ? "paid" : "released", units, ref },
    });
    if (updated.count !== 1) throw closed();
    const saved = await tx.user.update({
      where: { id: m.userId },
      data: { reservedCredits: { decrement: m.ceiling }, creditsRemaining: { decrement: total } },
      select: { creditsRemaining: true },
    });
    if (total > 0) {
      const entry = await tx.creditLedger.create({
        data: {
          userId: m.userId,
          delta: -total,
          balanceAfter: saved.creditsRemaining,
          action: m.action,
          ref,
        },
      });
      await tx.salesMeter.update({ where: { id: m.id }, data: { ledgerId: entry.id } });
    }
    await settleAllocation(tx, m, total);
  });
}

export async function settleShared(m: SalesMeter, ledgerId: string | null) {
  await prisma.$transaction(async (tx) => {
    const done = await tx.salesMeter.updateMany({
      where: { id: m.id, state: ledgerId ? "capturing" : "releasing" },
      data: { state: ledgerId ? "paid" : "released", ledgerId, nextCheckAt: null },
    });
    if (done.count === 1) await settleAllocation(tx, m, (m.units ?? 0) * m.price);
  });
}
