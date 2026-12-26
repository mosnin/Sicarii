import { emitStageChanged } from "@/lib/channels/stage-events";
import { prisma } from "@/lib/prisma";
import { queueDealEvent, withEvents } from "@/lib/admetos/outbox";
import { OpError } from "@/lib/op-error";

export const STAGES = ["NEW", "ENRICHED", "PROSPECTING", "ENGAGING", "REPLYING", "WON", "LOST"] as const;
export const CONVO = ["OPEN", "AWAITING_REPLY", "STALLED", "CLOSED"] as const;
export const MAX_DEAL_AMOUNT = 2147483647;
type Stage = (typeof STAGES)[number];
type Convo = (typeof CONVO)[number];

/**
 * The closedAt a stage move leaves: stamped when a deal moves into WON or LOST,
 * cleared when it moves back out, unchanged on value edits.
 */
export function closedAtFor(previous: string, next: string | undefined, now: Date): { closedAt?: Date | null } {
  if (!next || next === previous) return {};
  const isClosed = (s: string) => s === "WON" || s === "LOST";
  if (isClosed(next)) return { closedAt: now };
  return isClosed(previous) ? { closedAt: null } : {};
}

export async function updatePipelineEntry(
  userId: string,
  pipelineId: string,
  entryId: string,
  patch: {
    stage?: Stage;
    dealScore?: number | null;
    conversationStatus?: Convo;
    /** Integer minor units (cents), set together with currency; null clears both. */
    amount?: number | null;
    currency?: string | null;
  },
) {
  if (patch.stage !== undefined && !STAGES.includes(patch.stage)) throw new OpError("Invalid stage", 400);
  if (patch.conversationStatus !== undefined && !CONVO.includes(patch.conversationStatus)) throw new OpError("Invalid conversation status", 400);
  if (patch.dealScore != null && (!Number.isInteger(patch.dealScore) || patch.dealScore < 0 || patch.dealScore > 100)) throw new OpError("dealScore must be 0-100", 400);
  if ((patch.amount === undefined) !== (patch.currency === undefined) || (patch.amount === null) !== (patch.currency === null)) {
    throw new OpError("amount and currency are set together", 400);
  }
  if (patch.amount != null && (!Number.isSafeInteger(patch.amount) || patch.amount < 0 || patch.amount > MAX_DEAL_AMOUNT)) {
    throw new OpError("amount must be a whole number of minor units (cents), 0 to 2147483647", 400);
  }
  if (patch.currency != null && !/^[A-Z]{3}$/.test(patch.currency)) throw new OpError("currency must be an ISO 4217 code like USD", 400);

  // Compare the version we read inside the transaction. A racing edit
  // must be retried against its new state, never silently overwritten.
  const { before, updated } = await withEvents(
    async (tx) => {
      const before = await tx.pipelineEntry.findFirst({
        where: { id: entryId, userId, pipelineId },
        select: { stage: true, amount: true, currency: true, updatedAt: true },
      });
      if (!before) throw new OpError("Entry not found", 404);
      const now = new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1));
      const changed = await tx.pipelineEntry.updateMany({
        where: { id: entryId, userId, pipelineId, updatedAt: before.updatedAt },
        data: {
          ...(patch.stage !== undefined ? { stage: patch.stage } : {}),
          ...(patch.conversationStatus !== undefined ? { conversationStatus: patch.conversationStatus } : {}),
          ...(patch.dealScore !== undefined ? { dealScore: patch.dealScore } : {}),
          ...(patch.amount !== undefined ? { amount: patch.amount, currency: patch.currency } : {}),
          ...closedAtFor(before.stage, patch.stage, now),
          lastActivityAt: now,
          updatedAt: now,
        },
      });
      if (changed.count !== 1) throw new OpError("Entry changed. Refresh and retry.", 409);
      const updated = await tx.pipelineEntry.findUniqueOrThrow({ where: { id: entryId } });
      return { before, updated };
    },
    async (tx, change, cfg) => {
      await queueDealEvent(tx, cfg, change.updated.id, change.before);
    },
    prisma,
  );
  if (patch.stage && before.stage !== patch.stage) await emitStageChanged(userId, { id: entryId, pipelineId, contactId: updated.contactId, stage: patch.stage, previousStage: before.stage });
  return updated;
}
