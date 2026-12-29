// Self-optimising revenue flywheel (docs/SALES.md §7.5, §8.4): turn-level drop-off curves, champion, challenger tests
// with a two-proportion z-test and minimum samples, and the unit-economics circuit breaker.

export function dropOffCurve(calls: Array<{ variant: string; hangupSec?: number; hangupTurn?: number }>, horizonSec = 60) {
  const by = new Map<string, typeof calls>();
  for (const c of calls) by.set(c.variant, [...(by.get(c.variant) ?? []), c]);
  return [...by].map(([variant, cs]) => ({
    variant,
    n: cs.length,
    stillOn: Array.from({ length: horizonSec + 1 }, (_, s) => Number((cs.filter((c) => c.hangupSec === undefined || c.hangupSec > s).length / cs.length).toFixed(3))),
    byTurn: Object.fromEntries([...new Set(cs.map((c) => c.hangupTurn).filter((t): t is number => t !== undefined))].sort((a, b) => a - b).map((t) => [t, cs.filter((c) => c.hangupTurn === t).length])),
    medianHangupSec: (() => { const v = cs.map((c) => c.hangupSec).filter((x): x is number => x !== undefined).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)]! : null; })(),
  }));
}

/** Standard normal CDF (Abramowitz, Stegun 7.1.26). */
function phi(z: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return 0.5 * (1 + Math.sign(z) * y);
}

/** 80/20 champion, challenger: promote the challenger only when it wins at significance with enough samples. */
export function championChallenger(champion: { n: number; wins: number }, challenger: { n: number; wins: number }, opts = { alpha: 0.05, minSamples: 200, minLift: 0 }) {
  const p1 = champion.wins / Math.max(1, champion.n);
  const p2 = challenger.wins / Math.max(1, challenger.n);
  const pooled = (champion.wins + challenger.wins) / Math.max(1, champion.n + challenger.n);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / Math.max(1, champion.n) + 1 / Math.max(1, challenger.n)));
  const z = se ? (p2 - p1) / se : 0;
  const pValue = 2 * (1 - phi(Math.abs(z)));
  const enough = champion.n >= opts.minSamples && challenger.n >= opts.minSamples;
  const decision = !enough ? "keep_testing" : pValue < opts.alpha && p2 - p1 > opts.minLift ? "promote_challenger" : pValue < opts.alpha && p2 < p1 ? "kill_challenger" : "keep_testing";
  return { championRate: Number(p1.toFixed(4)), challengerRate: Number(p2.toFixed(4)), z: Number(z.toFixed(3)), pValue: Number(pValue.toFixed(4)), decision, split: { champion: 0.8, challenger: 0.2 } };
}

/** Pause a campaign/vertical whose cost per meeting (or per acquisition) crosses its target. */
export function unitEconomicsBreaker(rows: Array<{ key: string; dials: number; connects: number; meetings: number; revenueUsd: number; costUsd: number }>, target: { maxCostPerMeetingUsd: number; minRevenuePer100DialsUsd?: number; minDials?: number }) {
  return rows.map((r) => {
    const cpm = r.meetings ? r.costUsd / r.meetings : r.costUsd > 0 ? Infinity : 0;
    const rev100 = r.dials ? (r.revenueUsd / r.dials) * 100 : 0;
    const enough = r.dials >= (target.minDials ?? 100);
    const breach = enough && (cpm > target.maxCostPerMeetingUsd || (target.minRevenuePer100DialsUsd !== undefined && rev100 < target.minRevenuePer100DialsUsd));
    return { key: r.key, costPerConnectUsd: r.connects ? Number((r.costUsd / r.connects).toFixed(2)) : null, costPerMeetingUsd: Number.isFinite(cpm) ? Number(cpm.toFixed(2)) : null, revenuePer100DialsUsd: Number(rev100.toFixed(2)), action: breach ? ("pause" as const) : enough ? ("continue" as const) : ("collect_data" as const) };
  });
}

/**
 * Mixture sequential probability ratio test on two conversion arms (Johari et al., "always valid inference"). The
 * nightly fixed z-test above is read every night, and a test read repeatedly rejects a true null far more often than
 * its nominal alpha. The mSPRT's likelihood ratio is a martingale under the null, so by Ville's inequality the chance
 * it ever crosses 1/alpha is at most alpha, however often it is read. `tau` is the prior width over the true lift: it
 * sets how fast the test is for a given effect size, not whether it is valid. The default, 0.1, is tuned for the
 * lifts a revision canary is run to find (a conversion rate moving by ten points or more).
 */
export function mSprt(champion: { n: number; wins: number }, challenger: { n: number; wins: number }, opts: { alpha?: number; minSamples?: number; tau?: number } = {}) {
  const alpha = opts.alpha ?? 0.05;
  const tau = opts.tau ?? 0.1;
  const [n1, n2] = [Math.max(1, champion.n), Math.max(1, challenger.n)];
  const p1 = champion.wins / n1;
  const p2 = challenger.wins / n2;
  const pooled = (champion.wins + challenger.wins) / (n1 + n2);
  const variance = Math.max(1e-9, pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  const delta = p2 - p1;
  const nEff = 1 / (1 / n1 + 1 / n2);
  // Λ = sqrt(V / (V + τ²n_eff)) · exp(n_eff δ² τ² / (2 V (V + τ² n_eff))), with V the pooled per-observation variance.
  const v = variance * nEff;
  const logLambda = 0.5 * Math.log(v / (v + tau * tau * nEff)) + (nEff * delta * delta * tau * tau) / (2 * v * (v + tau * tau * nEff) / nEff);
  const threshold = Math.log(1 / alpha);
  const enough = champion.n >= (opts.minSamples ?? 200) && challenger.n >= (opts.minSamples ?? 200);
  const decision = !enough || logLambda < threshold ? ("keep_testing" as const) : delta > 0 ? ("promote_challenger" as const) : ("kill_challenger" as const);
  return {
    championRate: Number(p1.toFixed(4)), challengerRate: Number(p2.toFixed(4)), lift: Number(delta.toFixed(4)),
    logLikelihoodRatio: Number(logLambda.toFixed(4)), threshold: Number(threshold.toFixed(4)), alpha, tau, decision,
    /** The anytime-valid p-value, 1/Λ: unlike a fixed test's, it may be read at any time without inflating alpha. */
    pValue: Number(Math.min(1, Math.exp(-logLambda)).toFixed(4)),
    alwaysValid: true,
  };
}
