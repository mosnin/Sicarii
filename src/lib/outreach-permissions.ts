import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { prisma } from "@/lib/prisma";
import { classifyReply } from "@/lib/signals/reply";

const limit = 200;
const inbound = { where: { direction: "INBOUND" as const }, take: limit + 1 };
export const outreachHistory = {
  emails: { ...inbound, select: { subject: true, body: true } },
  socialMessages: { ...inbound, select: { body: true } },
};

type Message = { subject?: string | null; body?: string | null };
type History = { emails: Message[]; socialMessages: Message[] };

// A negative check here does not provide consent. The caller still owns its channel policy.
export function outreachBlock({ emails, socialMessages }: History) {
  if (emails.length > limit || socialMessages.length > limit) {
    return "Review contact permissions. Inbound history exceeds the review limit.";
  }
  for (const message of [...emails, ...socialMessages]) {
    if ((message.body?.length ?? 0) > 8192 || (message.subject?.length ?? 0) > 8192) {
      return "Review contact permissions. A message exceeds the review limit.";
    }
    if (classifyReply(message) === "opt_out") return "Outreach blocked. This contact requested no further messages.";
  }
  return null;
}

// Read both channels in one bounded statement on the caller's connection.
// Keep one extra row and character per field so overflow always blocks.
// An empty join means a valid contact without history. A missing owner
// must never appear to be a clear permission check.
export async function historyBlock(tx: Prisma.TransactionClient, userId: string, contactId: string) {
  type Row = { source: "mail" | "social" | null; subject: string | null; body: string | null };
  const rows = await tx.$queryRaw<Row[]>`
    SELECT h.source,h.subject,h.body
    FROM contacts p LEFT JOIN LATERAL (
      (SELECT 'mail' AS source,left(m.subject,8193) AS subject,left(m.body,8193) AS body
       FROM contact_emails m
       WHERE m."contactId"=p.id AND m.direction='INBOUND' LIMIT ${limit + 1}::int)
      UNION ALL
      (SELECT 'social',NULL::text,left(m.body,8193)
       FROM contact_social_messages m
       WHERE m."contactId"=p.id AND m.direction='INBOUND' LIMIT ${limit + 1}::int)
    ) h ON true
    WHERE p."userId"=${userId} AND p.id=${contactId}`;
  if (!rows.length) return "The contact is unavailable in this workspace.";
  return outreachBlock({
    emails: rows.filter(r => r.source === "mail"),
    socialMessages: rows.filter(r => r.source === "social"),
  });
}

// Keep message content out of list results and tool responses.
export function eligibleContacts<T extends History>(rows: T[]) {
  return rows.filter(row => !outreachBlock(row)).map(({ emails, socialMessages, ...contact }) => {
    void emails;
    void socialMessages;
    return contact;
  });
}

export async function checkOutreach(contactId: string) {
  const where = { contactId, direction: "INBOUND" as const };
  const [emails, socialMessages] = await Promise.all([
    prisma.contactEmail.findMany({ ...outreachHistory.emails, where }),
    prisma.contactSocialMessage.findMany({ ...outreachHistory.socialMessages, where }),
  ]);
  const reason = outreachBlock({ emails, socialMessages });
  if (reason) throw new OpError(reason, 409);
}
