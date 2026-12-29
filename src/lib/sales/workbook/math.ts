import { decimal } from "../records/normalize";

// Scalars occupy the same finite grid as CRM NUMERIC(32,12). No floating
// conversion, including when the input has more than 53 significant bits.
const unit = BigInt(10) ** BigInt(12);
const limit = BigInt(10) ** BigInt(32);
export function units(s: string) {
  const [w, f = ""] = decimal(s).replace(/^-/, "").split(".");
  return (s.startsWith("-") ? -BigInt(1) : BigInt(1)) * BigInt(w + f.padEnd(12, "0"));
}
export class ArithmeticIssue extends Error {
  constructor(readonly code: "overflow" | "zero_divisor" | "bad_counts" | "no_trials" | "bad_probability") {
    super(code);
  }
}
const abs = (a: bigint) => (a < BigInt(0) ? -a : a);
export function render(n: bigint) {
  if (abs(n) >= limit) throw new ArithmeticIssue("overflow");
  const s = abs(n).toString().padStart(13, "0");
  const frac = s.slice(-12).replace(/0+$/, "");
  return (n < BigInt(0) ? "-" : "") + s.slice(0, -12) + (frac ? "." + frac : "");
}
// Round the result of one operator once, ties to even, symmetric at zero.
// Products and sums are never rounded just to fit an intermediate register.
export function nearest(a: bigint, b: bigint) {
  if (b === BigInt(0)) throw new ArithmeticIssue("zero_divisor");
  const n = abs(a),
    d = abs(b),
    q = n / d,
    twice = BigInt(2) * (n % d);
  return (
    (a < BigInt(0) !== b < BigInt(0) ? -BigInt(1) : BigInt(1)) *
    (q + (twice > d || (twice === d && q % BigInt(2) !== BigInt(0)) ? BigInt(1) : BigInt(0)))
  );
}
function countPair([wins, total]: bigint[]) {
  if (wins < BigInt(0) || wins > total || wins % unit || total % unit)
    throw new ArithmeticIssue("bad_counts");
  return [wins / unit, total / unit] as const;
}
// Invert the score test on [0,wins/n]. q=1.96^2=2401/625.
// Only the lower root can cross this interval's interior. Return the greatest
// point on our grid that is no larger than the lower limit. This avoids
// subtracting two nearly equal square roots for small success counts.
export function wilsonLower(a: bigint[]) {
  const [s, n] = countPair(a);
  if (n === BigInt(0)) throw new ArithmeticIssue("no_trials");
  // At a perfect observed rate, the upper root is exactly one. Exclude it.
  let lo = BigInt(0),
    hi = s === n ? unit - BigInt(1) : (s * unit) / n;
  while (lo < hi) {
    const x = (lo + hi + BigInt(1)) / BigInt(2);
    const d = s * unit - n * x;
    if (BigInt(625) * d * d >= BigInt(2401) * n * x * (unit - x)) lo = x;
    else hi = x - BigInt(1);
  }
  return lo;
}
export const numbers = [
  "add",
  "subtract",
  "multiply",
  "divide",
  "minimum",
  "maximum",
  "average",
  "observedRate",
  "expectedValue",
  "wilsonLower",
  "jeffreysMean",
] as const;
export function calculate(op: (typeof numbers)[number], strings: string[]) {
  const a = strings.map(units);
  const [f, s] = a;
  switch (op) {
    case "add":
      return render(a.reduce((x, y) => x + y));
    case "subtract":
      return render(f - s);
    case "multiply":
      return render(
        nearest(
          a.reduce((x, y) => x * y),
          unit ** BigInt(a.length - 1),
        ),
      );
    case "divide":
      return render(nearest(f * unit, s));
    case "minimum":
      return render(a.reduce((x, y) => (x < y ? x : y)));
    case "maximum":
      return render(a.reduce((x, y) => (x > y ? x : y)));
    case "average":
      return render(
        nearest(
          a.reduce((x, y) => x + y),
          BigInt(a.length),
        ),
      );
    case "observedRate": {
      const [wins, n] = countPair(a);
      if (n === BigInt(0)) throw new ArithmeticIssue("no_trials");
      return render(nearest(wins * unit, n));
    }
    case "expectedValue":
      if (s < BigInt(0) || s > unit) throw new ArithmeticIssue("bad_probability");
      return render(nearest(f * s, unit));
    case "wilsonLower":
      return render(wilsonLower(a));
    case "jeffreysMean": {
      const [wins, n] = countPair(a);
      return render(nearest((BigInt(2) * wins + BigInt(1)) * unit, BigInt(2) * (n + BigInt(1))));
    }
  }
}
