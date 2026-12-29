import type { Prisma } from "@/generated/prisma/client";
import { withdrawWork } from "@/lib/sales/authority";

// Call under lockMembership for the selected account. Check the account
// again on the update. Credentials and delegated leases change in one commit.
export async function revokeLocked(
  tx: Prisma.TransactionClient,
  accountId: string,
  grantId: string,
  reason: string,
  actor?: string,
) {
  const at = new Date();
  const updated = await tx.oauthGrant.updateMany({
    where: { id: grantId, accountId, revokedAt: null },
    data: { revokedAt: at, revokedReason: reason, ...(actor ? { revokedBy: actor } : {}) },
  });
  if (!updated.count) return false;
  await tx.oauthToken.updateMany({ where: { grantId, revokedAt: null }, data: { revokedAt: at } });
  await tx.oauthAuthCode.updateMany({ where: { grantId, consumedAt: null }, data: { consumedAt: at } });
  await withdrawWork(tx, accountId, { delegate: "grant:" + grantId });
  return true;
}
