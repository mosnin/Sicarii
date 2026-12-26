import { cache } from "react";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getBilling } from "@/lib/credits";
import { OpError } from "@/lib/op-error";
import { authorizeWork } from "@/lib/sales/authority";
import { authorized, obstacle } from "./transfer";
import { configuration } from "./client";
import { principal, hash } from "./context";

type Person = { userId: string; actor: string };
export const receiptOptions = {
  recent: z.number().int().min(1).max(50).optional().describe("Own charge receipts (default none)."),
  before: z.string().max(80).optional().describe("Use the returned cursor with recent."),
};
const cursor = z.tuple([z.string().datetime(), z.string().uuid()]);
const states = ["placing", "held", "capturing", "releasing", "unconfirmed"];
export const receiptPage = z
  .object({
    queue: z.enum(["all", "pending", "paid", "review"]).default("all"),
    limit: z.coerce.number().int().min(1).max(50).default(12),
    before: z.string().max(80).optional(),
  })
  .strict();
type Page = z.infer<typeof receiptPage>;
async function receipts(
  tx: Prisma.TransactionClient,
  userId: string,
  { queue, limit, before }: Page,
  actorHash?: string,
) {
  const key = before ? cursor.safeParse(before.split("~")) : null;
  if (key && !key.success) throw new OpError("Invalid receipt cursor.", 400);
  const end = key?.data;
  const list = await tx.salesMeter.findMany({
    where: {
      userId,
      actorHash,
      ...(queue === "all" ? {} : { state: queue === "pending" ? { in: states } : queue }),
      ...(end
        ? {
            OR: [
              { createdAt: { lt: new Date(end[0]) } },
              { createdAt: new Date(end[0]), id: { lt: end[1] } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      orgId: true,
      action: true,
      surface: true,
      state: true,
      units: true,
      price: true,
      ceiling: true,
      ledgerId: true,
      holdId: true,
      createdAt: true,
      expiresAt: true,
      nextCheckAt: true,
      retries: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  const last = list[limit - 1];
  return {
    items: list.slice(0, limit).map((m) => ({
      id: m.id,
      action: m.action,
      wallet: m.orgId ? "admetos" : "local",
      surface: m.surface,
      state: m.state,
      credits: m.state === "paid" ? (m.units ?? 0) * m.price : null,
      limit: m.ceiling,
      units: m.units,
      createdAt: m.createdAt.toISOString(),
      expiresAt: m.expiresAt.toISOString(),
      holdId: m.holdId,
      ledgerId: m.ledgerId,
      nextCheckAt: m.nextCheckAt?.toISOString() ?? null,
      attempts: m.retries,
    })),
    next: list.length > limit && last ? last.createdAt.toISOString() + "~" + last.id : null,
  };
}

export async function agentBalance(userId: string, opts: { recent?: number; before?: string }) {
  if (!opts.recent && opts.before) throw new OpError("Include recent when paging wallet receipts.", 400);
  const p = principal(userId);
  const statement =
    opts.recent && p && p.surface !== "job"
      ? await prisma.$transaction((tx) =>
          receipts(
            tx,
            userId,
            { queue: "all", limit: opts.recent!, before: opts.before },
            hash(userId, p.actor),
          ),
        )
      : null;
  const value = await getBilling(userId).catch((e) => {
    if (statement && e instanceof OpError) return { wallet: "unavailable" as const, creditsRemaining: null };
    throw e;
  });
  return { ...value, ...(statement ? { receipts: statement } : {}) };
}

// React request cache only. Do not block CRM reads on a billing outage.
// A timed out read is unavailable. It never becomes a local authorization.
export const displayBalance = cache(async (userId: string) => {
  let guard;
  try {
    return await Promise.race([
      getBilling(userId).catch(() => null),
      new Promise<null>((resolve) => {
        guard = setTimeout(() => resolve(null), 1800);
      }),
    ]);
  } finally {
    if (guard) clearTimeout(guard);
  }
});

export async function status(c: Person, admin: boolean, page: Page) {
  const { userId } = c;
  const value = await getBilling(userId).catch((e) => {
    if (e instanceof OpError) return null;
    throw e;
  });
  return prisma.$transaction(async (tx) => {
    const binding = await authorizeWork(tx, c, admin);
    if (!binding) throw new OpError("Verify this workspace first.", 403);
    const u = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        walletState: true,
        plan: true,
        reservedCredits: true,
        creditsRemaining: true,
        stripeCustomerId: true,
      },
    });
    const transfer = admin ? await tx.salesWalletTransfer.findUnique({ where: { userId } }) : null;
    const open = admin ? await tx.salesFunding.count({ where: { userId, closedAt: null } }) : 0;
    const obstacleNow = obstacle(u, open);
    const available = configuration()?.token.issuer === binding.issuer;
    const show =
      value &&
      ((value.wallet === "admetos" && u.walletState === "shared") ||
        (value.wallet === "local" && u.walletState === "local"));
    const review = admin ? await tx.salesMeter.count({ where: { userId, state: "review" } }) : 0;
    const pending = admin ? await tx.salesMeter.count({ where: { userId, state: { in: states } } }) : 0;
    return {
      admin,
      mode: u.walletState,
      plan: u.plan,
      pending,
      review,
      balance: show
        ? {
            wallet: value.wallet,
            creditsRemaining: value.creditsRemaining,
            heldMicros: value.heldMicros,
            balanceMicros: value.balanceMicros,
            availableMicros: value.availableMicros,
            admetosCredits: value.admetosCredits,
            reset: value.creditsResetAt?.toISOString() ?? null,
          }
        : null,
      transfer: admin
        ? {
            credits: transfer?.credits ?? u.creditsRemaining,
            open,
            enabled: available && !obstacleNow && authorized(binding, userId, u.creditsRemaining),
            issue: obstacleNow,
            connected: available,
            started: !!transfer?.importStartedAt,
            ledgerId: transfer?.ledgerId ?? null,
            migratedAt: transfer?.migratedAt?.toISOString() ?? null,
          }
        : null,
      charges: admin
        ? { ...(await receipts(tx, userId, page)), queue: page.queue, before: page.before ?? null }
        : null,
      asOf: new Date().toISOString(),
    };
  });
}
export type WalletStatus = Awaited<ReturnType<typeof status>>;
