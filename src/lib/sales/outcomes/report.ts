import { OpError } from "@/lib/op-error";
import { read, type Caller, type Tx } from "../records/access";
import { parse, maxSends, type Query } from "./contract";
import { estimate } from "./distribution";
import { evidenceQuery, type Evidence } from "./evidence";
export { input, description } from "./contract";

function fold(q: Query, asOf: Date, rows: Evidence[]) {
  const [total, ...weeks] = rows;
  if (!total || total.week !== null) throw new OpError("The outcome summary is unavailable.", 503);
  const { accepted, observed, mature, wins, unknown, excluded, repeats, sameCompany } = total;
  if (accepted > maxSends) throw new OpError("Narrow this selection to 100,000 initial sends or fewer.", 422);
  if (
    accepted !== excluded + repeats + sameCompany + observed ||
    mature > observed ||
    unknown + wins > mature
  )
    throw new OpError("The outcome totals could not be reconciled.", 503);
  const state = !observed
    ? "empty"
    : !mature
      ? "waiting"
      : unknown === mature
        ? "unknown"
        : total.incomplete === mature
          ? "historical"
          : unknown
            ? "partial"
            : "observed";
  const statistics =
    state === "historical" ? null : estimate({ wins, mature, unresolved: unknown }, q.scenario);
  const detail = q.detail
    ? {
        evidence: {
          accepted,
          excluded,
          repeats,
          sameCompany,
          incomplete: total.incomplete,
          broken: total.broken,
          ambiguous: total.ambiguous,
          uncertain: total.uncertain,
          unlinked: total.unlinked,
          threadOnly: total.threadOnly,
          automated: total.automated,
          bounces: total.bounces,
          delayed: total.delayed,
          underDay: total.underDay,
          underWeek: total.underWeek,
        },
        weeks: weeks.map(({ week, observed, mature, wins, unknown }) => ({
          week: week!,
          observed,
          mature,
          wins,
          unknown,
        })),
      }
    : {};
  return {
    asOf: asOf.toISOString(),
    campaignId: q.campaignId,
    ...(q.mailboxId ? { mailboxId: q.mailboxId } : {}),
    from: q.from,
    through: q.through,
    horizonDays: q.horizonDays,
    unit: q.unit,
    endpoint: q.endpoint,
    state,
    observed,
    mature,
    pending: observed - mature,
    wins,
    unknown,
    replies: total.replies,
    interested: total.interested,
    optOut: total.optOut,
    ...(q.scenario ? { scenario: { planned: q.scenario.planned, goal: q.scenario.goal } } : {}),
    statistics,
    assumptions:
      "Direct first-send matches. Rate CS 95% only for a prespecified independent stable stream. Predictive 90% conditional on comparable eligible traffic. No send authority.",
    ...detail,
  };
}

export type Report = ReturnType<typeof fold>;
export async function collect(tx: Tx, userId: string, q: Query) {
  const campaign = await tx.campaign.findFirst({ where: { userId, id: q.campaignId }, select: { id: true } });
  if (!campaign) throw new OpError("Campaign not found.", 404);
  if (
    q.mailboxId &&
    !(await tx.mailbox.findFirst({ where: { userId, id: q.mailboxId }, select: { id: true } }))
  )
    throw new OpError("Inbox not found.", 404);
  const [{ now }] = await tx.$queryRaw<
    { now: Date }[]
  >`SELECT date_trunc('milliseconds',transaction_timestamp()) AS now`;
  if (+q.start > +now || +q.stop > +now + 86_400_000) throw new OpError("Choose dates through today in UTC.");
  try {
    await tx.$executeRaw`SET LOCAL jit=off`;
    await tx.$executeRaw`SET LOCAL statement_timeout='5500ms'`;
    const rows = await tx.$queryRaw<Evidence[]>(evidenceQuery(userId, q, now));
    return fold(q, now, rows);
  } catch (e) {
    const error = e as {
      meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } };
    };
    if (error.meta?.code === "57014" || error.meta?.driverAdapterError?.cause?.originalCode === "57014")
      throw new OpError("Choose a shorter period or a single inbox to finish this read.", 422);
    throw e;
  }
}

export async function campaignOutcomes(c: Caller, raw: unknown) {
  const q = parse(raw);
  return read(c, "sales_campaign_outcomes", (tx) => collect(tx, c.userId, q));
}
