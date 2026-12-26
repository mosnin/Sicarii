import { z } from "zod";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { busConfig } from "@/lib/admetos/bus";
import { orgForTenant, writeOutbox } from "@/lib/admetos/outbox";
import { reviewEnvelope } from "@/lib/admetos/attribution";
import { proofOwners } from "@/lib/proof-owners";
import { analyzeConversation, HISTORY_LIMIT } from "@/lib/signals/conversation";

export const reviewInput = z.object({
  expectedRevision: z.number().int().nonnegative().max(2147483646),
  decision: z.enum(["qualified", "pending", "disqualified"]),
  fit: z.boolean(),
  evidence: z.string().regex(/^(email|social):[A-Za-z0-9_-]{1,128}$/).optional(),
  objection: z.enum(["price", "timing", "authority", "trust", "product", "other"]).optional(),
  nextStep: z.enum(["demo", "proposal", "contract", "meeting", "trial"]).optional(),
  dueAt: z.string().datetime({ offset: true }).optional(),
  agreed: z.boolean().default(false),
  responseId: z.string().uuid().optional(),
}).strict();
type Input = z.output<typeof reviewInput>;
type DB = Prisma.TransactionClient;
type Recurring = { category: string; buyers: number };

export function validateDecision(input: Input, now: Date) {
  if (input.objection && !input.evidence) throw new OpError("Select the buyer message supporting the objection.", 422);
  if (input.decision !== "qualified") return;
  if (!input.fit || !input.evidence || !input.agreed || !input.nextStep ||
      !input.dueAt || !(Date.parse(input.dueAt) > now.getTime())) {
    throw new OpError("Qualification requires fit, a buyer message and an agreed future step.", 422);
  }
}

async function ownedEntry(db: DB, userId: string, entryId: string) {
  const entry = await db.pipelineEntry.findFirst({
    where: { id: entryId, userId, contact: { userId }, pipeline: { userId } },
    select: { pipelineId: true, contactId: true, stage: true },
  });
  if (!entry) throw new OpError("Opportunity not found.", 404);
  return entry;
}

function latest(db: DB, userId: string, entryId: string) {
  return db.opportunityReview.findFirst({ where: { userId, entryId }, orderBy: { revision: "desc" } });
}

async function conversation(db: DB, userId: string, contactId: string, entryId: string, now: Date) {
  const where = { contactId, direction: "INBOUND" as const };
  const select = { id: true, body: true, sentAt: true, createdAt: true };
  const bounds = { where, orderBy: { createdAt: "desc" as const }, take: HISTORY_LIMIT + 1 };
  const [emails, social] = await Promise.all([
    db.contactEmail.findMany({ ...bounds, select: { ...select, subject: true } }),
    db.contactSocialMessage.findMany({ ...bounds, select }),
  ]);
  const owners = await proofOwners(db, userId, [contactId], emails, social);
  return analyzeConversation(emails, social, now, { entryId, owners });
}

export async function reviewOptions(userId: string, entryId: string, db: PrismaClient = prisma) {
  return db.$transaction(tx => readOptions(tx, userId, entryId), { isolationLevel: "RepeatableRead" });
}

async function readOptions(db: DB, userId: string, entryId: string) {
  const { pipelineId, contactId, stage } = await ownedEntry(db, userId, entryId);
  const now = new Date(Date.now());
  const [current, analysis, responses, groups] = await Promise.all([
    latest(db, userId, entryId),
    conversation(db, userId, contactId, entryId, now),
    db.campaignResponse.findMany({
      where: { userId, contactId, OR: [{ boundEntryId: null }, { boundEntryId: entryId }] },
      select: { id: true, reference: true, occurredAt: true }, orderBy: { occurredAt: "desc" }, take: 25,
    }),
    db.$queryRaw<Recurring[]>(Prisma.sql`
      SELECT objection AS category, count(DISTINCT "contactId")::int AS buyers
      FROM (SELECT DISTINCT ON ("entryId") "contactId", objection
            FROM opportunity_reviews WHERE "userId" = ${userId}
            ORDER BY "entryId", revision DESC) AS last
      WHERE objection IS NOT NULL GROUP BY objection
      HAVING count(DISTINCT "contactId") >= 2 ORDER BY buyers DESC, category
    `),
  ]);
  const overdue = !!(current?.dueAt && current.dueAt <= now && stage !== "WON" && stage !== "LOST");
  const changed = !!(current?.createdAt && analysis.messages.some(m => m.at > current.createdAt && m.intent !== "automated"));
  return { pipelineId, current, messages: analysis.messages, responses, recurring: groups, stage,
    conversation: { ...analysis.summary, overdue, changed } };
}

export async function recordReview(
  userId: string, actorId: string, entryId: string, body: unknown, db: PrismaClient = prisma,
) {
  const parsed = reviewInput.safeParse(body);
  if (!parsed.success) throw new OpError("Invalid review fields.", 422);
  const input = parsed.data;
  try {
    return await db.$transaction(async tx => {
      const { contactId, stage } = await ownedEntry(tx, userId, entryId);
      const prior = await latest(tx, userId, entryId);
      if ((prior?.revision ?? 0) !== input.expectedRevision) throw new OpError("Review changed. Refresh and retry.", 409);
      const now = new Date(Math.max(Date.now(), (prior?.createdAt.getTime() ?? 0) + 1));
      validateDecision(input, now);
      const qualified = input.decision === "qualified";
      if (qualified && (stage === "WON" || stage === "LOST")) throw new OpError("A closed deal cannot newly qualify.", 409);
      if (qualified && input.evidence) {
        // Serialize claims across purchases for this buyer. The same proof may
        // be cited again on the original opportunity, never on a second one.
        await tx.$queryRaw`SELECT id FROM contacts WHERE id = ${contactId} AND "userId" = ${userId} FOR UPDATE`;
        const claimed = await tx.opportunityReview.findFirst({
          where: { userId, contactId, evidence: input.evidence, decision: "qualified", entryId: { not: entryId } },
          select: { id: true },
        });
        if (claimed) throw new OpError("This message already qualified another purchase.", 409);
      }
      let observedAt = now;
      if (input.evidence) {
        // Check again on save. A new reply on either channel can invalidate an older selection.
        const { messages } = await conversation(tx, userId, contactId, entryId, now);
        const message = messages.find(m => m.ref === input.evidence);
        if (!message) throw new OpError("Inbound buyer evidence not found.", 404);
        observedAt = message.at;
        if (message.intent === "automated" || message.intent === "opt_out" || (qualified && !message.canQualify)) {
          throw new OpError("This evidence cannot support the decision. Refresh and check the latest replies.", 422);
        }
      }
      if (prior?.responseId && input.responseId && input.responseId !== prior.responseId) {
        throw new OpError("A linked opportunity cannot change its campaign response.", 409);
      }
      const responseId = prior?.responseId ?? input.responseId ?? null;
      const cfg = busConfig();
      const receipt = responseId ? await tx.campaignResponse.findFirst({
        where: { id: responseId, userId, contactId },
      }) : null;
      if (responseId) {
        if (!receipt || receipt.occurredAt > observedAt || (prior?.qualifiedAt && receipt.occurredAt > prior.qualifiedAt)) {
          throw new OpError("A matching response before the evidence is required.", 422);
        }
        if (!cfg || await orgForTenant(tx, cfg, userId) !== receipt.orgId) {
          throw new OpError("The original connection is unavailable. Retry when restored.", 409);
        }
        const claim = await tx.campaignResponse.updateMany({
          where: { id: responseId, userId, contactId, OR: [{ boundEntryId: null }, { boundEntryId: entryId }] },
          data: { boundEntryId: entryId },
        });
        if (claim.count !== 1) throw new OpError("Response already linked to another opportunity.", 409);
      }
      const saved = await tx.opportunityReview.create({ data: {
        entryId, contactId, userId, actorId, responseId, createdAt: now, revision: input.expectedRevision + 1,
        decision: input.decision, fit: input.fit, evidence: input.evidence, objection: input.objection,
        qualifiedAt: qualified ? prior?.qualifiedAt ?? now : null,
        nextStep: qualified ? input.nextStep : null, dueAt: qualified ? new Date(input.dueAt!) : null,
      } });
      if (receipt) await writeOutbox(tx, reviewEnvelope(receipt, saved));
      return saved;
    });
  } catch (err) {
    if ((err as { code?: string })?.code === "P2002") throw new OpError("Review changed. Refresh and retry.", 409);
    throw err;
  }
}
