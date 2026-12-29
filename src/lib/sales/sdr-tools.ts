import { z } from "zod";
import { setupSelection, setupVersion, researchTerms } from "@/lib/ai-sdr";
import { editAiSdrSetup, getAiSdrWorkspace, modelCapacity } from "@/lib/ai-sdr-store";
import { expected, currentProof, verifyClaims } from "@/lib/knowledge";
import { activeProof, currentKnowledge, readAccess, verifyKnowledgeClaims } from "@/lib/knowledge-store";
import { OpError } from "@/lib/op-error";
import type { Caller } from "./work";
import { databaseNow } from "./work-dispatch";
import { readSnapshot } from "./snapshot";

export const descriptions = {
  sales_knowledge:
    "Read current sales guidance and up to five approved quotes. Notes are unverified. Supply selected sourceIds or use the newest. Check expectedRevision when preparing a draft.",
  sales_check_claims:
    "Compare 1 to 20 literal statements to their active human approvals at a revision. No network validation or sending permission.",
  sales_sdr:
    "List sales development setups, blockers and costs. Pass id for the exact research target and knowledge references. Follow next with before. No recipient data.",
  sales_sdr_capacity:
    "Model shared daily capacity across 1 to 64 current setups. Pass setups as id and revision pairs. Planning only. No slot reservation or send authority.",
  sales_propose_sdr:
    "Attach a draft Treg research plan to an editable setup for human approval. Reuse the same UUID key and revision on retry. No spend, approval, import or send.",
};
export const knowledgeInput = z
  .object({ sourceIds: z.array(z.uuid()).max(5).optional(), expectedRevision: expected.optional() })
  .strict();
export const listInput = z
  .object({
    id: z.uuid().optional(),
    before: z.uuid().optional(),
    archived: z.boolean().optional(),
    take: z.number().int().min(1).max(8).optional(),
  })
  .strict();
export const submitInput = setupVersion.extend({ key: z.uuid() }).strict();
export { verifyClaims, verifyKnowledgeClaims, setupSelection };

export async function brief(c: Caller, raw: unknown) {
  const parsed = knowledgeInput.safeParse(raw);
  if (!parsed.success) throw new OpError("Check the requested revision and statement IDs.");
  const { sourceIds, expectedRevision } = parsed.data;
  return readSnapshot(async (tx) => {
    await readAccess(tx, c);
    const { revision, guidance } = await currentKnowledge(tx, c.userId);
    if (expectedRevision !== undefined && expectedRevision !== revision)
      throw new OpError("Refresh the current guidance.", 409);
    const now = await databaseNow(tx);
    const rows = await activeProof(tx, c.userId, now, 5, sourceIds);
    const reviewed = rows
      .filter((r) => currentProof(r, +now))
      .map(({ id, statement, expiresAt }) => ({ id, statement, expiresAt }));
    const notes = Object.fromEntries(Object.entries(guidance).filter(([, v]) => !!v));
    return {
      revision,
      checkedAt: now.toISOString(),
      unverifiedGuidance: notes,
      reviewed,
      ...(sourceIds && { missing: sourceIds.filter((id) => !reviewed.some((r) => r.id === id)) }),
    };
  });
}
export async function setups(c: Caller, raw: unknown) {
  const input = listInput.safeParse(raw);
  if (!input.success) throw new OpError("Check setup filters.");
  const q = input.data;
  const page = await getAiSdrWorkspace(c, q.id ? q : { ...q, take: q.take ?? 5 }, true);
  return {
    checkedAt: page.env.checkedAt,
    next: page.next,
    items: page.items.map(({ id, config, revision, readiness: r, plan, editable }) => ({
      id,
      name: config.name,
      revision,
      editable,
      planId: plan?.id ?? null,
      status: plan?.status ?? config.state.toLowerCase(),
      canPropose: r.canPropose && editable,
      blocked: r.checks.filter((k) => !k.ok).map((k) => k.key),
      room: r.room,
      lifetimeMicros: r.cost?.lifetimeMicros ?? null,
      ...(q.id && {
        target: r.cost ? researchTerms(config) : null,
        knowledgeRevision: config.knowledgeRevision,
        sourceIds: config.sourceIds,
        dailySendLimit: config.dailySendLimit,
        dailyDiscoveryLimit: config.dailyDiscoveryLimit,
        window: r.window,
        reviewRequired: true,
      }),
    })),
  };
}
export async function capacity(c: Caller, raw: unknown) {
  const { rows, ...totals } = await modelCapacity(c, raw);
  return {
    ...totals,
    rows: rows.map(({ id, revision, allocated, target, gap }) => ({ id, revision, allocated, target, gap })),
  };
}
export async function submit(c: Caller, raw: unknown) {
  const input = submitInput.safeParse(raw);
  if (!input.success) throw new OpError("Use a current setup ID, revision and stable UUID key.");
  return editAiSdrSetup(c, { ...input.data, action: "propose" });
}
