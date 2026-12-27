// Bernoulli observations with fixed binary endpoints. One call never fits
// hyperparameters to an observed winner. The Beta(1/2, 1/2) prior gives
// equal treatment to the two outcomes, even for boundary counts.
export const maxPopulation = 50_000_000;
export const maxPlanned = 50_000;
const count = (k: number, n = maxPopulation) => Number.isSafeInteger(k) && k >= 0 && k <= n;
function requireSample(wins: number, trials: number) {
  if (!count(trials) || !count(wins, trials) || !trials) throw new RangeError("Use observed, whole counts.");
}
type Range = readonly [number, number];
const halfLogTwoPi = 0.5 * Math.log(2 * Math.PI);
const halfLogPi = 0.5 * Math.log(Math.PI);
// Correction term in Stirling's formula for log Gamma(x). Called only at
// x>=16. The first omitted term has magnitude below 1.3e-14 at 16.
function correction(x: number) {
  const r = 1 / (x * x);
  return (1 / 12 + r * (-1 / 360 + r * (1 / 1260 - r / 1680))) / x;
}
// Strip the O(x log x) terms before combining. Direct log Gamma subtraction
// loses precision for very large samples with a near-zero success rate.
function halfResidual(k: number) {
  if (k === 0) return halfLogPi;
  if (k < 16) {
    let total = halfLogPi;
    for (let i = 0; i < k; i++) total += Math.log(i + 0.5);
    return total - k * Math.log(k) + k;
  }
  return halfLogTwoPi + k * Math.log1p(0.5 / k) - 0.5 + correction(k + 0.5);
}
function fullResidual(n: number) {
  if (n < 16) {
    let total = 0;
    for (let i = 2; i <= n; i++) total += Math.log(i);
    return total - n * Math.log(n) + n;
  }
  return halfLogTwoPi + 0.5 * Math.log(n) + correction(n);
}
// Log of the beta mixture likelihood ratio at the sample proportion.
export function mixtureMinimum(wins: number, n: number) {
  requireSample(wins, n);
  return halfResidual(wins) + halfResidual(n - wins) - fullResidual(n) - Math.log(Math.PI);
}
// Invert the beta mixture likelihood ratio E_n(p) < 1/alpha on both sides
// of its unique minimum. Return outer endpoints. Time-uniform coverage
// applies to a fixed, prospectively defined i.i.d. stream. A retrospective
// window or an outcome selected after inspecting the data forfeits it.
export function anytime(wins: number, n: number, alpha = 0.05): Range {
  if (!(alpha > 0 && alpha < 1)) throw new RangeError("Use a valid error probability.");
  const gap = -Math.log(alpha) - mixtureMinimum(wins, n);
  const x = wins / n;
  const y = (n - wins) / n;
  function inside(p: number) {
    // n times the Bernoulli KL divergence. log1p keeps small displacements.
    const a = wins ? -wins * Math.log1p((p - x) / x) : 0;
    const b = wins < n ? -(n - wins) * Math.log1p((x - p) / y) : 0;
    return a + b < gap;
  }
  function edge(out: number) {
    let at = x;
    for (let i = 0; i < 80; i++) {
      const mid = (out + at) / 2;
      if (mid === out || mid === at) break;
      if (inside(mid)) at = mid;
      else out = mid;
    }
    return out;
  }
  return [wins === 0 ? 0 : edge(0), wins === n ? 1 : edge(1)];
}

class Sum {
  total = 0;
  private low = 0;
  add(x: number) {
    const y = x - this.low;
    const t = this.total + y;
    this.low = t - this.total - y;
    this.total = t;
  }
}

export type Scenario = { planned: number; goal: number };
export type Quantiles = { low: number; median: number; high: number; mean: number; atLeastGoal: number };
// The posterior predictive count is beta-binomial, with both future
// sampling variation and uncertainty about p. Work in relative log weights
// to avoid underflow of P(Y=0) when the distribution is very concentrated.
export function predictive(wins: number, n: number, { planned: m, goal }: Scenario): Quantiles {
  requireSample(wins, n);
  if (!count(m, maxPlanned) || !m || !count(goal, m) || !goal)
    throw new RangeError("Choose a positive goal no larger than the plan.");
  const a = wins + 0.5,
    b = n - wins + 0.5;
  const log = new Sum();
  const mass = new Float64Array(m + 1);
  let top = 0;
  for (let i = 0; i < m; i++) {
    log.add(Math.log(((m - i) * (a + i)) / ((i + 1) * (b + m - i - 1))));
    top = Math.max(top, log.total);
    mass[i + 1] = log.total;
  }
  const sum = new Sum(),
    tail = new Sum();
  for (let i = 0; i <= m; i++) {
    mass[i] = Math.exp(mass[i] - top);
    sum.add(mass[i]);
    if (i >= goal) tail.add(mass[i]);
  }
  const integral = new Sum();
  let low = -1,
    median = -1,
    high = -1;
  for (let i = 0; i <= m; i++) {
    integral.add(mass[i]);
    const q = integral.total / sum.total;
    if (low < 0 && q >= 0.05) low = i;
    if (median < 0 && (q >= 0.5 || (wins * 2 === n && 2 * i + 1 === m))) median = i;
    if (q >= 0.95) {
      high = i;
      break;
    }
  }
  return { low, median, high, mean: m * (a / (n + 1)), atLeastGoal: Math.min(1, tail.total / sum.total) };
}

export type Observation = { wins: number; mature: number; unresolved: number };
export function estimate({ wins, mature: n, unresolved: u }: Observation, scenario?: Scenario) {
  if (!count(n) || !count(u, n) || !count(wins, n - u))
    throw new RangeError("Check the cohort and unknown outcomes.");
  if (!n || n === u) return null;
  // The Bernoulli mixture inverts to ordered endpoints; the beta posterior
  // increases in stochastic order with wins at fixed n. Opposite completions
  // therefore bound the rate, interval and predictive quantiles for every
  // possible allocation of the unresolved outcomes.
  const lower = anytime(wins, n);
  const upper = u ? anytime(wins + u, n) : lower;
  const forecast = scenario
    ? {
        minimum: predictive(wins, n, scenario),
        ...(u ? { maximum: predictive(wins + u, n, scenario) } : {}),
      }
    : undefined;
  return {
    observed: [wins / n, (wins + u) / n] as const,
    estimate: [(wins + 0.5) / (n + 1), (wins + u + 0.5) / (n + 1)] as const,
    confidence: [lower[0], upper[1]] as const,
    ...(forecast && { forecast }),
  };
}
