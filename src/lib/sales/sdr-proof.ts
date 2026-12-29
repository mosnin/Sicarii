import { z } from "zod";
import type { Prisma, SalesResearchPlan } from "@/generated/prisma/client";
import type { Caller } from "./work";
import { OpError } from "@/lib/op-error";
import { activeProof, currentKnowledge, lockKnowledge } from "@/lib/knowledge-store";
import { aiSdrConfigSchema, researchTerms, type AiSdrConfig } from "@/lib/ai-sdr";
import { databaseNow } from "./work-dispatch";
import { fingerprint } from "./research-ledger";

type Tx = Prisma.TransactionClient;
export function parseTerms(raw: unknown) {
  const result = aiSdrConfigSchema.safeParse(raw);
  if (!result.success) throw new OpError("This setup needs a new review.", 409);
  return result.data;
}
const stale = () =>
  new OpError(
    "This proposal needs a new setup review. Close the plan and review the current evidence and senders.",
    409,
  );

export async function checkLinks(tx: Tx, userId: string, q: AiSdrConfig) {
  const latest = await currentKnowledge(tx, userId);
  if (q.knowledgeRevision !== latest.revision)
    throw new OpError("Knowledge changed. Review the latest revision and save the setup again.", 409);
  const now = await databaseNow(tx);
  const proof = q.sourceIds.length ? await activeProof(tx, userId, now, 5, q.sourceIds) : [];
  if (proof.length !== q.sourceIds.length)
    throw new OpError("Check each statement. One is missing, expired or withdrawn.", 409);
  const owned = q.mailboxIds.length
    ? await tx.mailbox.findMany({
        where: { userId, id: { in: q.mailboxIds } },
        select: { id: true, email: true, provider: true },
        orderBy: { id: "asc" },
      })
    : [];
  if (owned.length !== q.mailboxIds.length)
    throw new OpError("Select mailboxes that still belong to this workspace.", 409);
  return fingerprint({ revision: latest.revision, guidance: latest.guidance, proof, owned });
}

const snapshot = z.object({
  pins: z.string().length(64),
  config: aiSdrConfigSchema,
});
export async function validateSetupApproval(tx: Tx, c: Caller, p: SalesResearchPlan) {
  // Only proposals created through the setup use these extra conditions.
  // Preserve the original approval and stopping paths for ordinary plans.
  const linked = await tx.aiSdrRevision.findFirst({
    where: { userId: p.userId, planId: p.id, action: "propose" },
    select: {
      revision: true,
      terms: true,
      config: {
        select: { revision: true, terms: true, issuer: true, orgId: true, planId: true, state: true },
      },
    },
  });
  if (!linked) return;
  await lockKnowledge(tx, c);
  const stamp = snapshot.safeParse(linked.terms);
  const current = linked.config;
  if (
    !stamp.success ||
    current.revision !== linked.revision ||
    current.state !== "DRAFT" ||
    current.issuer !== p.issuer ||
    current.orgId !== p.orgId ||
    current.planId !== p.id
  )
    throw stale();
  const q = stamp.data.config;
  if (fingerprint(current.terms) !== fingerprint(q) || fingerprint(researchTerms(q)) !== p.specHash)
    throw stale();
  try {
    const live = await checkLinks(tx, p.userId, q);
    if (live !== stamp.data.pins) throw stale();
  } catch (e) {
    if (e instanceof OpError && e.status === 409) throw stale();
    throw e;
  }
}
