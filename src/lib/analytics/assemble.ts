import { OpError } from "../op-error";
import type { AnalyticsRange } from "../analytics-range";
import { assembleUsage } from "../channels/usage";
import { maxSends } from "../sales/outcomes/contract";
import type { Evidence } from "../sales/outcomes/evidence";
import type { ActivityKey, DailyCount, CreditRow, ResearchRow, TaskRow } from "./queries";

export type Inputs = {
  counts: DailyCount[];
  credits: CreditRow[];
  research: ResearchRow[];
  tasks: TaskRow[];
  evidence: Evidence[];
};
function inconsistent(): never {
  throw new OpError("Report totals do not reconcile. Review the underlying records.", 503);
}
function count(n: number) {
  return n >= 0 && Number.isSafeInteger(n) ? n : inconsistent();
}
const empty = () =>
  ({
    people: 0,
    companies: 0,
    opportunities: 0,
    sent: 0,
    initial: 0,
    booked: 0,
    replies: 0,
    positive: 0,
    optOut: 0,
  }) satisfies Record<ActivityKey, number>;
function period(rows: Inputs, current: boolean) {
  const totals = empty();
  for (const v of rows.counts) if (v.current === current) totals[v.kind] = count(totals[v.kind] + count(v.n));
  if (totals.positive + totals.optOut > totals.replies || totals.initial > totals.sent) inconsistent();
  const billed = assembleUsage(rows.credits.filter((v) => v.current === current));
  const research = { requests: 0, delegatedRequests: 0, micros: 0, delegatedMicros: 0 };
  for (const v of rows.research) {
    if (v.current !== current) continue;
    if (v.invalid) inconsistent();
    const micros = count(Number(v.micros));
    research.requests = count(research.requests + count(v.requests));
    research.micros = count(research.micros + micros);
    if (v.delegated) {
      research.delegatedRequests = count(research.delegatedRequests + v.requests);
      research.delegatedMicros = count(research.delegatedMicros + micros);
    }
  }
  const tasks = { member: 0, mcp: 0, internal: 0, other: 0 };
  const medianSeconds: Record<keyof typeof tasks, number | null> = {
    member: null,
    mcp: null,
    internal: null,
    other: null,
  };
  for (const v of rows.tasks) {
    if (v.current !== current) continue;
    if (tasks[v.kind] !== 0) inconsistent();
    tasks[v.kind] = count(v.n);
    medianSeconds[v.kind] = v.seconds === null ? null : count(v.seconds);
  }
  const completed = count(tasks.member + tasks.mcp + tasks.internal + tasks.other);
  return {
    totals: { ...totals, completed, credits: billed.totalCredits, researchMicros: research.micros },
    tasks,
    medianSeconds,
    research,
    byWallet: billed.byWallet,
  };
}

function delivery(sent: number, total: Evidence | undefined, horizonDays: number) {
  if (!total || total.week !== null) return inconsistent();
  if (sent > maxSends) {
    if (total.accepted !== maxSends + 1) inconsistent();
    return {
      unit: "message" as const,
      horizonDays,
      state: "over_limit" as const,
      accepted: sent,
      limit: maxSends,
    };
  }
  const {
    accepted,
    observed,
    excluded,
    mature,
    replies,
    unknown,
    interested,
    optOut,
    broken,
    ambiguous,
    incomplete,
    unlinked,
    threadOnly,
    uncertain,
    bounces,
    automated,
    delayed,
    underDay,
    underWeek,
  } = total;
  for (const [k, n] of Object.entries(total)) if (k !== "week") count(n as number);
  if (
    accepted !== sent ||
    accepted !== excluded + observed ||
    mature > observed ||
    replies + unknown > mature ||
    interested > replies ||
    optOut > replies ||
    underDay > underWeek ||
    underWeek > replies ||
    total.wins !== replies ||
    incomplete > mature ||
    broken + ambiguous > mature ||
    threadOnly > unlinked ||
    unlinked > mature ||
    uncertain > mature ||
    delayed > mature ||
    bounces > mature ||
    automated > mature
  )
    inconsistent();
  // Identification interval for this finite, mature population. There is
  // no independence assumption across follow-ups, inboxes or recipients.
  const possible = mature ? { minimum: replies, maximum: replies + unknown, denominator: mature } : null;
  const state: "empty" | "waiting" | "unknown" | "partial" | "observed" = !observed
    ? "empty"
    : !mature
      ? "waiting"
      : unknown === mature
        ? "unknown"
        : unknown
          ? "partial"
          : "observed";
  return {
    unit: "message" as const,
    horizonDays,
    state,
    accepted,
    excluded,
    eligible: observed,
    mature,
    pending: observed - mature,
    replies,
    interested,
    optOut,
    unknown,
    possible,
    diagnostics: {
      broken,
      ambiguous,
      incomplete,
      unlinked,
      threadOnly,
      uncertain,
      bounces,
      automated,
      delayed,
      underDay,
      underWeek,
    },
  };
}

export function assembleAnalyticsReport(r: AnalyticsRange, horizonDays: number, rows: Inputs) {
  const current = period(rows, true);
  const previous = period(rows, false);
  const days = new Map(r.days.map((day) => [day, { day, ...empty(), credits: 0 }]));
  for (const v of rows.counts) {
    if (!v.current) continue;
    const record = days.get(v.day);
    if (!record) inconsistent();
    record[v.kind] = count(record[v.kind] + v.n);
  }
  for (const v of rows.credits) {
    if (!v.current) continue;
    const record = days.get(v.day);
    if (!record) inconsistent();
    record.credits = count(record.credits + Number(v.credits));
  }
  const cohort = delivery(current.totals.sent, rows.evidence[0], horizonDays);
  const metrics = (Object.keys(current.totals) as (keyof typeof current.totals)[]).map((id) => ({
    id,
    value: current.totals[id],
    previous: previous.totals[id],
    difference: current.totals[id] - previous.totals[id],
  }));
  return {
    asOf: r.now.toISOString(),
    range: {
      from: r.from,
      to: r.to,
      days: r.days.length,
      timeZone: "UTC",
      observedUntil: r.stop.toISOString(),
      comparisonFrom: r.previousStart.toISOString(),
      comparisonUntil: r.previousStop.toISOString(),
    },
    metrics,
    cohort,
    channels: {
      current: current.tasks,
      previous: previous.tasks,
      medianSeconds: current.medianSeconds,
      previousMedianSeconds: previous.medianSeconds,
    },
    spend: {
      credits: current.byWallet,
      previousCredits: previous.byWallet,
      research: current.research,
      previousResearch: previous.research,
    },
    days: [...days.values()],
  };
}
export type AnalyticsReport = ReturnType<typeof assembleAnalyticsReport>;
