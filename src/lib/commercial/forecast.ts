// Forecasting from the workspace's own history (round-5 plan N7). Three readings of the same quarter, triangulated:
// what the team has committed, the open pipeline weighted by the stage win rates this workspace actually achieved, and
// what its velocity says it will close in the days that remain. None is trusted alone. The blend shifts towards commit
// as the quarter runs out, because late in a quarter the deals are known and the statistics are thin.
import type { PipelineStage } from "./pipeline";

/** A deal that has finished, won or lost: the history every number below is learned from. */
export interface ClosedDeal {
  id: string;
  segment?: string;
  amountUsd: number;
  createdAt: string;
  closedAt: string;
  won: boolean;
  /** The furthest stage it reached before closing. */
  stageReached: PipelineStage;
}

/** Commit categories, as a seller would call them on a forecast call. */
export type ForecastCategory = "commit" | "best_case" | "pipeline" | "omitted";

export interface OpenDeal {
  id: string;
  segment?: string;
  stage: PipelineStage;
  amountUsd: number;
  createdAt: string;
  stageSince: string;
  closeDate: string;
  category?: ForecastCategory;
}

const DAY = 86_400_000;
const days = (a: number, b: number) => Math.max(0, (b - a) / DAY);
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : 0);

/**
 * Win rate per stage reached, Laplace-smoothed towards the overall rate so a stage with three deals in it does not
 * swing the forecast. This is the workspace's own history, never a vendor benchmark.
 */
export function stageWinRates(history: ClosedDeal[], prior = 8): Partial<Record<PipelineStage, number>> {
  const overall = history.length ? history.filter((d) => d.won).length / history.length : 0.2;
  const out: Partial<Record<PipelineStage, number>> = {};
  const byStage = new Map<PipelineStage, ClosedDeal[]>();
  for (const d of history) byStage.set(d.stageReached, [...(byStage.get(d.stageReached) ?? []), d]);
  for (const [stage, ds] of byStage) out[stage] = Number(((ds.filter((d) => d.won).length + prior * overall) / (ds.length + prior)).toFixed(4));
  return out;
}

export interface VelocityStats { deals: number; winRate: number; medianCycleDays: number; avgDealUsd: number; wonPerDayUsd: number; coverage: number }

/** Win rate, sales cycle, deal size and the daily closed-won run rate; coverage is the pipeline multiple 1 / win rate. */
export function velocityStats(history: ClosedDeal[], windowDays = 365, asOf = Date.now()): VelocityStats {
  const recent = history.filter((d) => asOf - Date.parse(d.closedAt) <= windowDays * DAY);
  const pool = recent.length >= 20 ? recent : history;
  if (!pool.length) return { deals: 0, winRate: 0, medianCycleDays: 0, avgDealUsd: 0, wonPerDayUsd: 0, coverage: 0 };
  const won = pool.filter((d) => d.won);
  const winRate = won.length / pool.length;
  const span = Math.max(1, days(Math.min(...pool.map((d) => Date.parse(d.closedAt))), Math.max(...pool.map((d) => Date.parse(d.closedAt)))));
  return {
    deals: pool.length,
    winRate: Number(winRate.toFixed(4)),
    medianCycleDays: Math.round(median(pool.map((d) => days(Date.parse(d.createdAt), Date.parse(d.closedAt))))),
    avgDealUsd: Math.round(won.reduce((s, d) => s + d.amountUsd, 0) / Math.max(1, won.length)),
    wonPerDayUsd: Number((won.reduce((s, d) => s + d.amountUsd, 0) / span).toFixed(2)),
    coverage: winRate ? Number((1 / winRate).toFixed(3)) : 0,
  };
}

/** How much of each commit category a team of this history actually lands. */
export const CATEGORY_WEIGHTS: Record<ForecastCategory, number> = { commit: 0.9, best_case: 0.5, pipeline: 0.15, omitted: 0 };

export interface QuarterForecast {
  asOf: string;
  quarterEnd: string;
  /** Share of the quarter already elapsed, 0..1. */
  progress: number;
  closedWonUsd: number;
  openUsd: number;
  forecastUsd: number;
  lowUsd: number;
  highUsd: number;
  coverage: number;
  methods: { commitUsd: number; stageWeightedUsd: number; velocityUsd: number; weights: { commit: number; stage: number; velocity: number } };
  deals: Array<{ id: string; stage: PipelineStage; amountUsd: number; p: number; expectedUsd: number }>;
}

/**
 * The quarter's forecast: closed-won so far plus a blend of the three readings of what is still open. Deals whose
 * close date falls after the quarter are left out of the stage-weighted and commit readings, because they are not this
 * quarter's revenue however likely they are.
 */
export function forecastQuarter(open: OpenDeal[], history: ClosedDeal[], opts: { asOf: string; quarterStart: string; quarterEnd: string; closedWonUsd: number }): QuarterForecast {
  const asOf = Date.parse(opts.asOf);
  const start = Date.parse(opts.quarterStart);
  const end = Date.parse(opts.quarterEnd);
  const progress = Math.max(0, Math.min(1, (asOf - start) / Math.max(1, end - start)));
  const rates = stageWinRates(history);
  const v = velocityStats(history, 365, asOf);
  const inQuarter = open.filter((d) => Date.parse(d.closeDate) <= end);
  const pFor = (d: OpenDeal) => rates[d.stage] ?? v.winRate ?? 0.2;

  const commitUsd = inQuarter.reduce((s, d) => s + d.amountUsd * CATEGORY_WEIGHTS[d.category ?? "pipeline"], 0);
  const stageWeightedUsd = inQuarter.reduce((s, d) => s + d.amountUsd * pFor(d), 0);
  // Velocity: the run rate over the days left, less whatever of the quarter's own pace is already in closed-won.
  const velocityUsd = v.wonPerDayUsd * days(asOf, end);

  // Early in the quarter the statistics carry it; late on the named deals do. The weights always sum to 1.
  const wCommit = 0.25 + 0.45 * progress;
  const wStage = 0.45 - 0.2 * progress;
  const wVelocity = Math.max(0, 1 - wCommit - wStage);
  const blended = commitUsd * wCommit + stageWeightedUsd * wStage + velocityUsd * wVelocity;
  const forecastUsd = Math.round(opts.closedWonUsd + blended);
  // The range is the spread of the three readings, never narrower than a fifth of the open pipeline's expected value.
  const readings = [commitUsd, stageWeightedUsd, velocityUsd];
  const spread = Math.max(Math.max(...readings) - Math.min(...readings), stageWeightedUsd * 0.2) / 2;
  return {
    asOf: opts.asOf,
    quarterEnd: opts.quarterEnd,
    progress: Number(progress.toFixed(3)),
    closedWonUsd: Math.round(opts.closedWonUsd),
    openUsd: Math.round(inQuarter.reduce((s, d) => s + d.amountUsd, 0)),
    forecastUsd,
    lowUsd: Math.round(Math.max(opts.closedWonUsd, forecastUsd - spread)),
    highUsd: Math.round(forecastUsd + spread),
    coverage: v.coverage,
    methods: { commitUsd: Math.round(commitUsd), stageWeightedUsd: Math.round(stageWeightedUsd), velocityUsd: Math.round(velocityUsd), weights: { commit: Number(wCommit.toFixed(3)), stage: Number(wStage.toFixed(3)), velocity: Number(wVelocity.toFixed(3)) } },
    deals: inQuarter.map((d) => ({ id: d.id, stage: d.stage, amountUsd: d.amountUsd, p: Number(pFor(d).toFixed(4)), expectedUsd: Math.round(d.amountUsd * pFor(d)) })),
  };
}

/** Brier score over per-deal probabilities: 0 is perfect, 0.25 is a coin flip on a balanced set. */
export function brierScore(preds: Array<{ p: number; won: boolean }>): number {
  if (!preds.length) return 1;
  return Number((preds.reduce((s, x) => s + (x.p - (x.won ? 1 : 0)) ** 2, 0) / preds.length).toFixed(4));
}

/** A stored snapshot, so forecast-against-actual can be reported once the quarter is over. */
export interface ForecastSnapshot { tenantId: string; at: string; quarter: string; forecastUsd: number; lowUsd: number; highUsd: number; closedWonUsd: number; openUsd: number; coverage: number; methods: QuarterForecast["methods"] }

/** Forecast against what the quarter actually closed, for the snapshots of one quarter. */
export function forecastAccuracy(snapshots: Array<{ at: string; forecastUsd: number }>, actualUsd: number) {
  return snapshots
    .slice()
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((s) => ({ at: s.at, forecastUsd: s.forecastUsd, actualUsd, errorUsd: s.forecastUsd - actualUsd, errorPct: Number(((s.forecastUsd - actualUsd) / Math.max(1, actualUsd)).toFixed(4)) }));
}
