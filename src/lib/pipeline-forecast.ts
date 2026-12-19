import type { PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { proofOwners } from "@/lib/proof-owners";
import { analyzeConversation, HISTORY_LIMIT } from "@/lib/signals/conversation";

const DAY = 86_400_000;
const HORIZON = 30 * DAY;
const MIN_SAMPLE = 20;
const LIMIT = 200;
type Review = { decision: string; qualifiedAt: Date | null; createdAt: Date; dueAt: Date | null; fit: boolean; evidence: string | null };
type Deal = { id: string; amount: number | null; currency: string | null; stage: string;
  closedAt: Date | null; opportunityReviews: Review[] };
type Conversation = ReturnType<typeof analyzeConversation>;
type Open = Deal & { analysis: Conversation };

function initial(deal: Deal) {
  return deal.opportunityReviews.find(r => r.decision === "qualified" && r.qualifiedAt)?.qualifiedAt;
}

function estimate(history: Deal[], age: number, now: Date) {
  let sample = 0, won = 0;
  for (const past of history) {
    const first = initial(past);
    if (!first || +first > +now - HORIZON || +first < +now - HORIZON - 180 * DAY) continue;
    const closed = past.stage === "WON" || past.stage === "LOST";
    if (closed && (!past.closedAt || past.closedAt > now || +past.closedAt <= +first + age)) continue;
    sample++;
    if (past.stage === "WON" && past.closedAt && +past.closedAt <= +first + HORIZON) won++;
  }
  if (sample < MIN_SAMPLE) return { sample, won, probability: null };
  return { sample, won, probability: won / sample };
}

function priority(deal: Open, now: Date) {
  const current = deal.opportunityReviews.at(-1);
  const { summary, messages } = deal.analysis;
  const first = initial(deal);
  const state = (rank: number, reason: string, eligible = false) => ({ rank, reason, eligible });
  if (summary.blocked) return state(8, summary.segment);
  if (current?.decision === "disqualified") return state(9, "Disqualified");
  if (current?.decision !== "qualified") {
    return messages.find(m => m.ref === summary.evidence)?.intent === "buying"
      ? state(2, "Buyer request needs review") : state(6, "Qualification pending");
  }
  if (!first || first > now || !current.fit || !messages.some(m => m.ref === current.evidence && m.canQualify))
    return state(1, "Verify buyer evidence");
  if (summary.evidence && messages.some(m => m.ref === summary.evidence && m.at > current.createdAt))
    return state(1, "New reply since review");
  if (+now - +first >= HORIZON) return state(1, "Outside forecast window");
  if (!current.dueAt || current.dueAt <= now) return state(0, "Overdue step needs review");
  if (!deal.currency || !["USD", "CAD", "EUR", "GBP", "AUD"].includes(deal.currency) || deal.amount == null || deal.amount <= 0)
    return state(3, "Confirm deal value");
  return +current.dueAt <= +now + 2 * DAY ? state(4, "Step due within 48 hours", true)
    : state(5, "Agreed step scheduled", true);
}

export function planPipeline(open: Open[], history: Deal[], now: Date) {
  const totals = new Map<string, { currency: string; value: number; expected: number; covered: number; deals: number }>();
  const queue = open.map(deal => {
    const flag = priority(deal, now);
    const due = deal.opportunityReviews.at(-1)?.dueAt ?? null;
    const first = initial(deal);
    const model = flag.eligible && first ? estimate(history, +now - +first, now) : null;
    const value = deal.amount;
    const currency = deal.currency;
    const projection = model?.probability != null && value != null ? Math.round(value * model.probability) : null;
    if (flag.eligible && currency && value != null) {
      const total = totals.get(currency) ?? { currency, value: 0, expected: 0, covered: 0, deals: 0 };
      total.value += value;
      total.deals++;
      if (projection != null) { total.expected += projection; total.covered++; }
      totals.set(currency, total);
    }
    return { id: deal.id, ...flag, due, model, projection, currency, value };
  }).sort((a, b) => a.rank - b.rank || (a.due?.getTime() ?? Infinity) - (b.due?.getTime() ?? Infinity)
    || a.id.localeCompare(b.id));
  return { asOf: now, queue, minimum: MIN_SAMPLE,
    currencies: Array.from(totals.values(), t => ({...t, expected: t.covered === t.deals ? t.expected : null })) };
}

export async function pipelineForecast(userId: string, pipelineId: string, db: PrismaClient = prisma) {
  return db.$transaction(async tx => {
    const pipeline = await tx.pipeline.findFirst({ where: { userId, id: pipelineId }, select: { id: true } });
    if (!pipeline) throw new OpError("Pipeline not found.", 404);
    const now = new Date(Date.now());
    const entries = await tx.pipelineEntry.findMany({
      where: { userId, pipelineId, contact: { userId } },
      select: { id: true, amount: true, currency: true, stage: true, closedAt: true, contactId: true,
        opportunityReviews: { where: { userId }, orderBy: { revision: "asc" },
          select: { decision: true, qualifiedAt: true, createdAt: true, dueAt: true, fit: true, evidence: true } } },
      take: LIMIT + 1,
    });
    if (entries.length > LIMIT) throw new OpError("This pipeline exceeds the interactive forecast limit of 200 entries.", 413);
    const active = entries.filter(e => e.stage !== "WON" && e.stage !== "LOST");
    const contactId = { in: active.map(e => e.contactId) };
    const where = { contactId, direction: "INBOUND" as const };
    const select = { id: true, contactId: true, sentAt: true, createdAt: true, body: true };
    const emails = await tx.contactEmail.findMany({ where, select: { ...select, subject: true }, take: 2001 });
    const social = await tx.contactSocialMessage.findMany({ where, select, take: 2001 });
    if (emails.length > 2000 || social.length > 2000) throw new OpError("Too many messages to check this pipeline completely.", 413);
    const owners = await proofOwners(tx, userId, contactId.in, emails, social);
    return planPipeline(active.map(e => ({
      ...e, analysis: analyzeConversation(
        emails.filter(m => m.contactId === e.contactId).slice(0, HISTORY_LIMIT + 1),
        social.filter(m => m.contactId === e.contactId).slice(0, HISTORY_LIMIT + 1), now, { entryId: e.id, owners }),
    })), entries, now);
  }, { isolationLevel: "RepeatableRead" });
}
export type PipelinePlan = Awaited<ReturnType<typeof pipelineForecast>>;
