import type { Prisma } from "@/generated/prisma/client";

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { authorizeWork, lockMembership } from "@/lib/sales/authority";

export type AdminIdentity = {
  account: { id: string };
  actor: { id: string };
  workspaceRole: string | null;
};

/**
 * Recheck the actor inside the same transaction as a workspace capability change.
 * A concurrent membership update or uninstall takes the same workspace lock.
 * Keep external IO outside this transaction.
 */
export async function adminChange<T>(
  ctx: AdminIdentity,
  apply: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (ctx.workspaceRole !== "admin") throw new OpError("Workspace admin required.", 403);
  return prisma.$transaction(async (tx) => {
    await lockMembership(tx, ctx.account.id);
    await authorizeWork(tx, { userId: ctx.account.id, actor: "human:" + ctx.actor.id }, true);
    return apply(tx);
  });
}
