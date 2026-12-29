import type { Prisma } from "@/generated/prisma/client";

// Match the write rule across all pipelines and past revisions. Look up just
// the bounded input messages, once per forecast. Conflicting history has no owner.
export async function proofOwners(
  db: Prisma.TransactionClient, userId: string, contactIds: string[],
  emails: { id: string }[], social: { id: string }[],
) {
  const refs = [...emails.map(m => "email:" + m.id), ...social.map(m => "social:" + m.id)];
  const owners = new Map<string, string | null>();
  if (!refs.length) return owners;
  const claims = await db.opportunityReview.groupBy({
    by: ["evidence", "entryId"],
    where: { userId, contactId: { in: contactIds }, decision: "qualified", evidence: { in: refs } },
  });
  for (const { evidence, entryId } of claims) {
    if (evidence) owners.set(evidence, owners.has(evidence) ? null : entryId);
  }
  return owners;
}
