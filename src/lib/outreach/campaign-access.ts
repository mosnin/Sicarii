import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { prisma } from "@/lib/prisma";
import { authorizeWork } from "@/lib/sales/authority";
import { issuer } from "@/lib/sales/plans/context";
import { announceMail } from "@/lib/sales/live";
import type { Caller } from "@/lib/sales/work";
export type { Caller };
export type Tx = Prisma.TransactionClient;

export async function campaignAuthority(tx: Tx, caller: Caller) {
  const binding = await authorizeWork(tx, caller);
  if (!binding || !issuer() || binding.issuer !== issuer())
    throw new OpError("Use the original Admetos workspace.", 403);
}

// Re-read authority inside the write. Acquire settings before campaigns
// to order stop/edit operations with the sender's final reservation.
export async function campaignWrite<T>(caller: Caller, id: string | null, apply: (tx: Tx) => Promise<T>) {
  const { userId } = caller;
  const result = await prisma.$transaction(
    async (tx) => {
      await campaignAuthority(tx, caller);
      await tx.$queryRaw`SELECT 1 FROM outreach_settings WHERE "userId"=${userId} FOR SHARE`;
      if (id !== null)
        await tx.$queryRaw`SELECT id FROM campaigns WHERE "userId"=${userId} AND id=${id} FOR UPDATE`;
      return apply(tx);
    },
    { timeout: 15000 },
  );
  await announceMail(userId);
  return result;
}
