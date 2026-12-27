import type { OutboundEmail, Prisma } from "@/generated/prisma/client";

// A web compose window cannot preserve reply threading, campaign tracking
// or bulk unsubscribe headers. Limit it to individual correspondence.
export function canUseGmail(row: OutboundEmail) {
  return (
    row.status === "PENDING_APPROVAL" &&
    !row.sentAt &&
    !row.claimedAt &&
    !row.campaignId &&
    !row.enrollmentId &&
    !row.step &&
    !row.threadId &&
    !row.inReplyTo &&
    (row.kind === "MANUAL" || row.kind === "LEAD_ANSWER")
  );
}
export type Sender = { id: string; email: string };
export async function defaultGmail(tx: Prisma.TransactionClient, userId: string, rows: OutboundEmail[]) {
  if (!rows.some((r) => !r.mailboxId && canUseGmail(r))) return null;
  return tx.mailbox.findFirst({
    where: { userId, provider: "GMAIL", status: "ACTIVE", campaignIds: { isEmpty: true } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, email: true },
  });
}
