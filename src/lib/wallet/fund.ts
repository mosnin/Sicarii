import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { hash } from "./context";
import { billing } from "./client";
import { account, currentTarget, localOnly, paused } from "./authority";

// Keep local checkouts and the freeze barrier in the same locking domain.
// Only close on a terminal provider outcome. A timeout is an open purchase.
export async function beginFunding(userId: string, provider: "x402" | "stripe", ref?: string) {
  if (provider === "x402" && !ref) throw new OpError("A payment reference is required.", 400);
  const requestHash = ref ? hash(provider, ref) : null;
  try {
    return await prisma.$transaction(async (tx) => {
      const user = await account(tx, userId);
      if (user.walletState !== "local") throw localOnly();
      return tx.salesFunding.create({
        data: {
          userId,
          provider,
          requestHash,
          validUntil: provider === "stripe" ? new Date(Date.now() + 86400000) : null,
        },
        select: { id: true },
      });
    });
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "P2002")
      throw new OpError(
        "A payment with this reference was already submitted. Reconcile it before trying again.",
        409,
      );
    throw e;
  }
}
export async function closeFunding(userId: string, id: string, provider: "x402" | "stripe") {
  await prisma.salesFunding.updateMany({
    where: { id, userId, provider, closedAt: null },
    data: { closedAt: new Date() },
  });
}
export async function purchaseMode(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { walletState: true } });
  if (!u) throw new OpError("Workspace unavailable.", 404);
  if (u.walletState === "local") return "local";
  if (u.walletState === "shared") return "admetos";
  throw paused();
}
export const noPlans = () =>
  new OpError(
    "This workspace uses Admetos billing. Scalar plan passes are unavailable for a shared wallet.",
    409,
    "admetos",
  );

export async function topUpChallenge(userId: string, credits: number, hasPayment: boolean) {
  if (hasPayment)
    throw new OpError(
      "Send payment only to the resource in the authorized Admetos challenge. Scalar cannot accept this payment.",
      409,
      "admetos",
    );
  const target = await prisma.$transaction((tx) => currentTarget(tx, userId));
  const challenge = await billing(target).challenge(credits * 10);
  await prisma.$transaction((tx) => currentTarget(tx, userId, target));
  return challenge;
}
