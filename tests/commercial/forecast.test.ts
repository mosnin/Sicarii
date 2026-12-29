// Forecast accuracy (round-5 plan N7 and the WP9 scorecard). The bar is measured, not asserted in prose: a synthetic
// CRM with known generative win rates (24 quarters, 3 segments) is forecast at mid-quarter and at week 10, and the
// absolute error against what that quarter actually closed must stay inside the plan's targets. The per-deal
// probability is scored with Brier, so a forecast that is right on average but useless per deal still fails.
import { describe, expect, it } from "vitest";
import { brierScore, forecastQuarter, stageWinRates, velocityStats, type ClosedDeal, type OpenDeal } from "../../src/lib/commercial/forecast";
import type { PipelineStage } from "../../src/lib/commercial/pipeline";

/** A deterministic 0..1 stream, so the backtest is the same on every machine and every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0; return s / 0x1_00_00_00_00; };
}

const SEGMENTS = [
  { name: "smb", winRate: 0.35, avgUsd: 6_000, cycleDays: 21 },
  { name: "mid", winRate: 0.22, avgUsd: 28_000, cycleDays: 55 },
  { name: "ent", winRate: 0.12, avgUsd: 120_000, cycleDays: 110 },
];
/**
 * The chance a deal at this stage eventually closes won, which the generator uses and the forecast must learn. These
 * are the separations a real pipeline shows: a deal in negotiation closes most of the time, one in discovery rarely.
 * They also fix the floor the Brier score can reach, mean p(1-p) = 0.153, since stage is all the information there is.
 */
const STAGE_P: Record<string, number> = { discovery: 0.06, qualified: 0.2, proposal: 0.5, negotiation: 0.82 };
const STAGES: PipelineStage[] = ["discovery", "qualified", "proposal", "negotiation"];
const DAY = 86_400_000;

/** One synthetic workspace: a continuous stream of deals over 24 quarters, read at any point in time. */
interface SynthDeal { id: string; segment: string; stage: PipelineStage; amountUsd: number; created: number; closes: number; won: boolean; category: "commit" | "best_case" | "pipeline" }

const QUARTERS = 24;

function world(seed: number) {
  const r = rng(seed);
  const t0 = Date.UTC(2020, 0, 1);
  const horizon = QUARTERS * 91 * DAY;
  const all: SynthDeal[] = [];
  let id = 0;
  // Deals are created at a steady rate across the whole history, so a quarter's closings come from several quarters'
  // creations, as they do in a real CRM.
  for (let day = 0; day < horizon / DAY; day++) {
    for (const seg of SEGMENTS) {
      const perDay = seg.name === "smb" ? 1.2 : seg.name === "mid" ? 0.5 : 0.18;
      for (let k = 0; k < Math.floor(perDay) + (r() < perDay % 1 ? 1 : 0); k++) {
        const created = t0 + day * DAY;
        const stage = STAGES[Math.min(STAGES.length - 1, Math.floor(r() * 4))]!;
        const won = r() < STAGE_P[stage]!;
        const amountUsd = Math.round(seg.avgUsd * (0.6 + r() * 0.8));
        const closes = created + Math.max(3, Math.round(seg.cycleDays * (0.5 + r()))) * DAY;
        // Sellers call most of what they win commit, and talk up a quarter of what they lose.
        const category = won ? (r() < 0.75 ? "commit" : "best_case") : r() < 0.25 ? "commit" : "pipeline";
        all.push({ id: `d${id++}`, segment: seg.name, stage, amountUsd, created, closes, won, category });
      }
    }
  }
  const quarters = Array.from({ length: QUARTERS }, (_, q) => ({ start: t0 + q * 91 * DAY, end: t0 + (q + 1) * 91 * DAY }));
  const closedBefore = (at: number): ClosedDeal[] => all.filter((d) => d.closes < at).map((d) => ({ id: d.id, segment: d.segment, amountUsd: d.amountUsd, createdAt: new Date(d.created).toISOString(), closedAt: new Date(d.closes).toISOString(), won: d.won, stageReached: d.stage }));
  const openAt = (at: number): OpenDeal[] => all.filter((d) => d.created <= at && d.closes > at).map((d) => ({ id: d.id, segment: d.segment, stage: d.stage, amountUsd: d.amountUsd, createdAt: new Date(d.created).toISOString(), stageSince: new Date(d.created).toISOString(), closeDate: new Date(d.closes).toISOString(), category: d.category }));
  const wonBetween = (from: number, to: number) => all.filter((d) => d.won && d.closes >= from && d.closes < to).reduce((s, d) => s + d.amountUsd, 0);
  return { all, quarters, closedBefore, openAt, wonBetween };
}

describe("stage win rates and velocity from history", () => {
  it("recovers the generative stage win rates within a few points", () => {
    const w = world(7);
    const rates = stageWinRates(w.closedBefore(Infinity));
    for (const s of STAGES) expect(Math.abs(rates[s]! - STAGE_P[s]!)).toBeLessThan(0.06);
  });

  it("reports a win rate, a median cycle and the coverage multiple a team needs", () => {
    const w = world(7);
    const v = velocityStats(w.closedBefore(Infinity), 365, Date.UTC(2026, 0, 1));
    expect(v.winRate).toBeGreaterThan(0.1);
    expect(v.winRate).toBeLessThan(0.5);
    expect(v.medianCycleDays).toBeGreaterThan(10);
    expect(v.coverage).toBeCloseTo(1 / v.winRate, 2);
  });
});

describe("quarter forecast backtest", () => {
  const w = world(7);

  const run = (dayInQuarter: number) =>
    w.quarters.slice(6).map((q) => {
      const asOf = q.start + dayInQuarter * DAY;
      const actual = w.wonBetween(q.start, q.end);
      const f = forecastQuarter(w.openAt(asOf), w.closedBefore(asOf), { asOf: new Date(asOf).toISOString(), quarterStart: new Date(q.start).toISOString(), quarterEnd: new Date(q.end).toISOString(), closedWonUsd: w.wonBetween(q.start, asOf) });
      return Math.abs(f.forecastUsd - actual) / Math.max(1, actual);
    });

  const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]!;

  it("is within 10% median and 20% p90 at mid-quarter", () => {
    const errs = run(45);
    expect(pct(errs, 0.5)).toBeLessThanOrEqual(0.1);
    expect(pct(errs, 0.9)).toBeLessThanOrEqual(0.2);
  });

  it("is within 5% median at week 10", () => {
    expect(pct(run(70), 0.5)).toBeLessThanOrEqual(0.05);
  });

  it("scores per-deal probability at a Brier of 0.18 or better, close to this world's floor", () => {
    const rates = stageWinRates(w.closedBefore(Infinity));
    const preds = w.all.map((d) => ({ p: rates[d.stage] ?? 0.2, won: d.won }));
    // Nothing can beat mean p(1-p) here, because the only signal the generator gives is the stage.
    const floor = STAGES.reduce((s, st) => s + STAGE_P[st]! * (1 - STAGE_P[st]!), 0) / STAGES.length;
    expect(preds.length).toBeGreaterThan(200);
    expect(brierScore(preds)).toBeLessThanOrEqual(0.18);
    expect(brierScore(preds) - floor).toBeLessThan(0.02);
  });

  it("reports coverage and a range that brackets the point forecast", () => {
    const q = w.quarters[12]!;
    const mid = q.start + 45 * DAY;
    const f = forecastQuarter(w.openAt(mid), w.closedBefore(mid), { asOf: new Date(mid).toISOString(), quarterStart: new Date(q.start).toISOString(), quarterEnd: new Date(q.end).toISOString(), closedWonUsd: w.wonBetween(q.start, mid) });
    expect(f.lowUsd).toBeLessThanOrEqual(f.forecastUsd);
    expect(f.highUsd).toBeGreaterThanOrEqual(f.forecastUsd);
    expect(f.coverage).toBeGreaterThan(1);
    expect(f.methods.commitUsd).toBeGreaterThan(0);
    expect(f.methods.stageWeightedUsd).toBeGreaterThan(0);
    expect(f.methods.velocityUsd).toBeGreaterThan(0);
  });
});
