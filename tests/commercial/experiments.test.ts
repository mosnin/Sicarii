// Sequential testing for champion-challenger (round-5 plan #34). The nightly fixed z-test is peeked at every night,
// which inflates the false-promotion rate far above its nominal 5%. The replacement is a mixture sequential
// probability ratio test: its evidence can be read as often as you like without spending the error budget. The check
// is an A/A simulation, where the two arms are identical and every promotion is a false one.
import { describe, expect, it } from "vitest";
import { championChallenger, dropOffCurve, mSprt, unitEconomicsBreaker } from "../../src/lib/commercial/experiments";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0; return s / 0x1_00_00_00_00; };
}

/** One A/A run: both arms convert at `p`, read every `peekEvery` calls, with the given decision rule. */
function aaRun(decide: (a: { n: number; wins: number }, b: { n: number; wins: number }) => string, r: () => number, opts = { p: 0.2, calls: 4_000, peekEvery: 200 }) {
  const a = { n: 0, wins: 0 };
  const b = { n: 0, wins: 0 };
  for (let i = 0; i < opts.calls; i++) {
    const arm = i % 2 === 0 ? a : b;
    arm.n++;
    if (r() < opts.p) arm.wins++;
    if (i > 0 && i % opts.peekEvery === 0 && decide(a, b) === "promote_challenger") return true;
  }
  return decide(a, b) === "promote_challenger";
}

describe("sequential champion-challenger", () => {
  it("keeps false promotion at or under 5% on 1000 A/A simulations with nightly peeking", () => {
    const r = rng(11);
    let falseP = 0;
    for (let i = 0; i < 1_000; i++) if (aaRun((a, b) => mSprt(a, b, { alpha: 0.05, minSamples: 200 }).decision, r)) falseP++;
    expect(falseP / 1_000).toBeLessThanOrEqual(0.05);
  });

  it("the fixed z-test it replaces does not, which is why it was changed", () => {
    const r = rng(11);
    let falseP = 0;
    for (let i = 0; i < 1_000; i++) if (aaRun((a, b) => championChallenger(a, b, { alpha: 0.05, minSamples: 200, minLift: 0 }).decision, r)) falseP++;
    expect(falseP / 1_000).toBeGreaterThan(0.05);
  });

  it("still promotes a challenger that is genuinely better", () => {
    const r = rng(3);
    const champion = { n: 2_000, wins: 300 };
    const challenger = { n: 2_000, wins: 460 };
    const m = mSprt(champion, challenger, { alpha: 0.05, minSamples: 200 });
    expect(m.decision).toBe("promote_challenger");
    expect(m.logLikelihoodRatio).toBeGreaterThan(Math.log(1 / 0.05));
    expect(r()).toBeGreaterThanOrEqual(0);
  });

  it("kills a challenger that is clearly worse and waits while the evidence is thin", () => {
    expect(mSprt({ n: 2_000, wins: 460 }, { n: 2_000, wins: 300 }, { alpha: 0.05, minSamples: 200 }).decision).toBe("kill_challenger");
    expect(mSprt({ n: 50, wins: 10 }, { n: 50, wins: 20 }, { alpha: 0.05, minSamples: 200 }).decision).toBe("keep_testing");
  });
});

describe("drop-off curves per opener", () => {
  it("reports the survival curve and the median hangup for each opener variant", () => {
    const curves = dropOffCurve([
      { variant: "permission", hangupSec: 40 }, { variant: "permission", hangupSec: 50 }, { variant: "permission" },
      { variant: "bad_time", hangupSec: 4 }, { variant: "bad_time", hangupSec: 6 }, { variant: "bad_time", hangupSec: 8 },
    ], 60);
    const bad = curves.find((c) => c.variant === "bad_time")!;
    const good = curves.find((c) => c.variant === "permission")!;
    expect(bad.stillOn[10]).toBe(0);
    expect(good.stillOn[10]).toBe(1);
    expect(bad.medianHangupSec).toBe(6);
  });
});

describe("unit-economics breaker", () => {
  it("pauses a campaign whose cost per meeting passes the target and leaves a thin one collecting", () => {
    const rows = [
      { key: "camp_a", dials: 1_000, connects: 200, meetings: 2, revenueUsd: 0, costUsd: 400 },
      { key: "camp_b", dials: 1_000, connects: 250, meetings: 40, revenueUsd: 9_000, costUsd: 400 },
      { key: "camp_c", dials: 10, connects: 2, meetings: 0, revenueUsd: 0, costUsd: 5 },
    ];
    const out = unitEconomicsBreaker(rows, { maxCostPerMeetingUsd: 50, minDials: 100 });
    expect(out.find((r) => r.key === "camp_a")!.action).toBe("pause");
    expect(out.find((r) => r.key === "camp_b")!.action).toBe("continue");
    expect(out.find((r) => r.key === "camp_c")!.action).toBe("collect_data");
  });
});
