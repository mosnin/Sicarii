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
