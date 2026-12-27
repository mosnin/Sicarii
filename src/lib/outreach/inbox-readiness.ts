import type { Mailbox, Prisma } from "@/generated/prisma/client";

// The reader normally starts a pass every ten minutes. One delayed pass
// should not halt an entire day. A pending page is never considered fresh.
export const maxInboxAgeMs = 30 * 60_000;
type Health = Pick<Mailbox, "readFailures" | "syncPendingSince" | "lastSyncedAt">;
export function canStartOutreach(box: Health, now: Date) {
  if (box.syncPendingSince || box.readFailures !== 0 || !box.lastSyncedAt) return false;
  const age = now.getTime() - box.lastSyncedAt.getTime();
  return age >= 0 && age <= maxInboxAgeMs;
}

// Company stops and suppression apply to the workspace. A different
// sender must not be a way around an opt-out still waiting to be read.
export async function waitingForReplies(
  db: Pick<Prisma.TransactionClient, "mailMessage" | "mailbox">,
  userId: string,
) {
  const pending = await db.mailbox.findFirst({
    where: {
      userId,
      status: "ACTIVE",
      OR: [{ syncPendingSince: { not: null } }, { readFailures: { gt: 0 } }],
    },
    select: { id: true },
  });
  if (pending) return true;
  return !!(await db.mailMessage.findFirst({
    where: { userId, direction: "INBOUND", intent: null },
    select: { id: true },
  }));
}
