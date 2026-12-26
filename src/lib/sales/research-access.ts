import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { authorizedOrg, hash, type ResearchCaller } from "./research-ledger";
import type { researchReceipt } from "./candidates";

type Tx = Prisma.TransactionClient;
export function checkResearchTarget(c: ResearchCaller, domain?: string) {
  return prisma.$transaction(async (tx) => {
    await authorizedOrg(tx, c, c.actor.startsWith("human:"));
    if (
      domain &&
      (await tx.suppression.findFirst({
        where: { userId: c.userId, kind: "DOMAIN", undoneAt: null, value: domain },
        select: { id: true },
      }))
    )
      throw new OpError("Domain is suppressed. No lookup was made.", 409);
  });
}

// A request may outlive a grant. Check the principal, the organization
// and the exact settled receipt after provider I/O and on each replay.
export async function verifyResult(
  tx: Tx,
  c: ResearchCaller,
  preview: ReturnType<typeof researchReceipt>,
  admin: boolean,
) {
  const orgId = await authorizedOrg(tx, c, admin);
  if (
    !preview.operationId ||
    typeof preview.receipt.id !== "string" ||
    typeof preview.receipt.costMicros !== "number"
  )
    throw new OpError("A settled research receipt is required.", 409);
  const found = await tx.salesResearchRequest.findFirst({
    where: {
      id: preview.operationId,
      userId: c.userId,
      orgId,
      operation: preview.source,
      state: "settled",
      actorHash: hash(c.userId + "|" + c.actor),
      receiptId: preview.receipt.id,
      costMicros: preview.receipt.costMicros,
    },
    select: { id: true },
  });
  if (!found) throw new OpError("Research result unavailable in this workspace.", 403);
}

export async function blockedFields(tx: Tx, userId: string, domains: string[], emails: string[] = []) {
  const rules = await tx.suppression.findMany({
    where: {
      userId,
      undoneAt: null,
      OR: [
        { kind: "EMAIL", value: { in: emails } },
        { kind: "DOMAIN", value: { in: domains } },
      ],
    },
    select: { value: true },
  });
  return new Set(rules.map((r) => r.value));
}
