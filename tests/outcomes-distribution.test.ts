import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  anytime,
  estimate,
  mixtureMinimum,
  predictive,
  maxPlanned,
  maxPopulation,
} from "@/lib/sales/outcomes/distribution";

import { bounds, chance, observed } from "@/components/outreach/outcomes/format";

describe("First-send observation bounds", () => {
  it("keeps unknown observations and rounded probabilities distinct from impossible or guaranteed outcomes", () => {
    expect(observed({ wins: 0, mature: 0, unknown: 0 })).toBe("Unknown");
    expect(observed({ wins: 0, mature: 8, unknown: 8 })).toBe("Unknown");
    expect(observed({ wins: 0, mature: 8, unknown: 0 })).toBe("0%");
    expect(observed({ wins: 8, mature: 8, unknown: 0 })).toBe("100%");
    expect(observed({ wins: 10000, mature: 100000, unknown: 1 })).toBe("10% to 10.001%");
    expect(bounds(0, 0.00002, chance)).toBe("<0.1%");
    expect(bounds(1, 1, chance)).toBe(">99.9%");
  });

  it("refuses fabricated zero rates, inconsistent totals and unbounded plans", () => {
    expect(estimate({ wins: 0, mature: 0, unresolved: 0 })).toBeNull();
    expect(estimate({ wins: 0, mature: 8, unresolved: 8 })).toBeNull();
    for (const invalid of [-1, 0.5, NaN, Infinity, 11]) {
      expect(() => estimate({ wins: invalid, mature: 10, unresolved: 0 })).toThrow();
      expect(() => estimate({ wins: 1, mature: 10, unresolved: invalid })).toThrow();
      expect(() => predictive(1, 2, { planned: 10, goal: invalid })).toThrow();
    }
    expect(() => estimate({ wins: 5, mature: 5, unresolved: 1 })).toThrow();
    for (const m of [0, -1, 1.5, NaN, maxPlanned + 1])
      expect(() => predictive(1, 1, { planned: m, goal: 1 })).toThrow();
    for (const alpha of [0, NaN, 1, 1.01, -0.1]) expect(() => anytime(1, 2, alpha)).toThrow();
    expect(() => anytime(2, maxPopulation + 1)).toThrow();
    expect(() => anytime(0, 0)).toThrow();
  });

  it("encloses every completion of a selected, delayed or missing outcome", () => {
    const plan = { planned: 25, goal: 6 };
    let minGap = 1,
      maxGap = -1,
      checked = 0;
    for (let n = 1; n <= 52; n++) {
      let previous: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
      for (let k = 0; k <= n; k++) {
        const [lo, hi] = anytime(k, n);
        const p = predictive(k, n, plan);
        const values: [number, number, number, number, number, number] = [
          lo,
          hi,
          p.atLeastGoal,
          p.low,
          p.median,
          p.high,
        ];
        for (let i = 0; i < values.length; i++) minGap = Math.min(minGap, values[i] - previous[i]);
        previous = values;
        maxGap = Math.max(maxGap, lo - k / n, k / n - hi);
        checked++;
      }
    }
    expect(checked).toBe(1430);
    expect(minGap).toBeGreaterThanOrEqual(-1e-13);
    expect(maxGap).toBeLessThanOrEqual(0);
    const e = estimate({ wins: 7, mature: 31, unresolved: 9 }, plan)!;
    expect(e.observed).toEqual([7 / 31, 16 / 31]);
    expect(e.estimate).toEqual([7.5 / 32, 16.5 / 32]);
    expect(e.confidence).toEqual([anytime(7, 31)[0], anytime(16, 31)[1]]);
    expect(e.forecast).toEqual({ minimum: predictive(7, 31, plan), maximum: predictive(16, 31, plan) });
  });

  it("tracks the probability of ever crossing either boundary, without Monte Carlo", () => {
    function crossing(N: number, p: number) {
      let prob = [1],
        crossed = 0;
      for (let n = 1; n <= N; n++) {
        const next: number[] = [];
        for (let k = 0; k <= n; k++) {
          const mass = (prob[k - 1] ?? 0) * p + (prob[k] ?? 0) * (1 - p);
          const [low, high] = anytime(k, n);
          if (mass > 0 && (low > p || high < p)) {
            crossed += mass;
            next.push(0);
          } else next.push(mass);
        }
        prob = next;
      }
      expect(crossed + prob.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 11);
      return crossed;
    }
    const risk = [0, 0.0001, 0.001, 0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.9, 0.99, 0.9999, 1].map((p) =>
      crossing(128, p),
    );
    expect(Math.max(...risk)).toBeLessThanOrEqual(0.05);
  }, 15000);

  it("remains finite at both extremes and at full volume", () => {
    const n = maxPopulation;
    const plan = { planned: maxPlanned, goal: maxPlanned / 2 };
    for (const k of [0, 1, 17, 3000, n / 2, n - 3000, n - 17, n - 1, n]) {
      const [l, u] = anytime(k, n);
      const p = predictive(k, n, plan);
      expect(l).toBeCloseTo(1 - anytime(n - k, n)[1], 11);
      expect(l).toBeLessThanOrEqual(k / n);
      expect(u).toBeGreaterThanOrEqual(k / n);
      expect(p.low).toBeLessThanOrEqual(p.median);
      expect(p.high).toBeGreaterThanOrEqual(p.median);
      expect(p.atLeastGoal).toBeGreaterThanOrEqual(0);
      expect(p.atLeastGoal).toBeLessThanOrEqual(1);
    }
  });
  it.skipIf(process.env.SCALAR_OUTCOME_ORACLE !== "1")(
    "agrees with exact rational probabilities and inclusive quantiles",
    () => {
      const r = spawnSync("python3", ["scripts/outcomes-oracle.py"], {
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
      });
      expect(r.status, r.stderr).toBe(0);
      const rows = r.stdout.trim().split("\n");
      expect(rows).toHaveLength(3920);
      let worst = 0;
      for (const row of rows) {
        const [k, n, planned, goal, mean, tail, low, median, high, log] = JSON.parse(row);
        const p = predictive(k, n, { planned, goal });
        worst = Math.max(
          worst,
          Math.abs(log - mixtureMinimum(k, n)),
          Math.abs(p.mean - mean),
          Math.abs(p.atLeastGoal - tail),
        );
        expect([p.low, p.median, p.high], row).toEqual([low, median, high]);
      }
      expect(worst).toBeLessThan(1e-11);
    },
    60000,
  );
});
