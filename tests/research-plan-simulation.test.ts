import { it, expect } from "vitest";
import { bounds, validate } from "@/lib/sales/plans/spec";
import { path, type Evidence } from "@/lib/sales/plans/path";

// Both policies see the same deterministic providers. Build the answers
// before scheduling so action order cannot change the sequence of draws.
function simulate(seed: number) {
  let state = seed;
  function sample() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  const n = () => Math.floor(sample() * 10) + 1;
  const count = n();
  const people = Math.ceil(n() / 2);
  const budget = Math.floor(1000 + sample() * count * (740 + 855 * people));
  const q = validate({
    name: "Test",
    accounts: count,
    people,
    industry: "Robotics",
    title: "Director",
    enrich: true,
    cadence: "once",
    runs: 1,
    maxCallMicros: 1000,
    maxRunMicros: budget,
  });
  const firms = Array.from({ length: count }, (_, i) => ({
    name: "Firm " + i,
    domain: "firm" + i + ".test",
    industry: "Robotics",
  }));
  const world = new Map<string, Evidence>([["market", { companies: firms }]]);
  const blocked = new Set<string>();
  const company: string[] = [],
    search: string[] = [],
    profiles = Array.from({ length: people }, () => [] as string[]);
  let viable = 0;
  for (const [i, firm] of firms.entries()) {
    const domain = firm.domain;
    if (sample() < 0.08) {
      blocked.add(domain);
      continue;
    }
    company.push("company." + i);
    const same = sample() >= 0.1;
    world.set("company." + i, { companies: [same ? firm : { ...firm, name: "Changed company" }] });
    if (!same) continue;
    const rows = [];
    let valid = false;
    search.push("people." + i);
    for (let j = 0; j < people; j++) {
      const p = {
        domain,
        name: ["Alex", "Ali", "Casey", "Charlie", "Devon"][j] + " Kim",
        title: "Director",
        email: "contact" + j + "@" + domain,
      };
      if (sample() < 0.15) {
        rows.push({ ...p, title: "Former director" });
        continue;
      }
      rows.push(p);
      if (sample() < 0.08) {
        blocked.add(p.email);
        continue;
      }
      profiles[j].push("profile." + i + "." + j);
      const yes = sample() >= 0.2;
      world.set("profile." + i + "." + j, { people: [yes ? p : { ...p, domain: "other.test" }] });
      valid ||= yes;
    }
    if (valid) viable++;
    world.set("people." + i, { people: rows });
  }
  const limits = bounds(q);
  const run = (order?: string[]) => {
    const done = new Map<string, Evidence>();
    let paid = 0;
    for (;;) {
      const result = path(q, done, blocked);
      const slot = order ? order[done.size] : result.action?.slot;
      const cost = slot?.startsWith("company.") ? 740 : slot?.startsWith("profile.") ? 855 : 0;
      if (!slot || paid + Math.max(cost, 1) > limits.maxMicros)
        return { reviews: result.reviews.length, people: result.people, paid, steps: done.size };
      if (done.size >= limits.steps || done.has(slot) || !world.has(slot))
        throw new Error("Invalid position or excess purchase in scenario " + seed);
      paid += cost;
      done.set(slot, world.get(slot)!);
    }
  };
  return {
    current: run(),
    prior: run(["market", ...company, ...search, ...profiles.flat()]),
    oracle: Math.min(viable, Math.floor(limits.maxMicros / (740 + 855))),
    budget: limits.maxMicros,
  };
}

// The oracle knows which firms and people will validate before spending.
// Each reviewed firm costs at least 740 + 855 micro-USD in these scenarios.
it("keeps paired schedules under their limits and measures verified account coverage", () => {
  const measure = process.env.SCALAR_MEASURE_PLANS === "1";
  const scenarios = measure ? 10000 : 240;
  const total = () => ({ reviews: 0, people: 0, paid: 0, steps: 0, empty: 0 });
  const current = total(),
    prior = total();
  let optimum = 0,
    win = 0,
    loss = 0,
    sumSquares = 0,
    available = 0;
  for (let i = 0; i < scenarios; i++) {
    const x = simulate((Math.imul(i + 1, 2654435761) + 20261226) >>> 0);
    optimum += x.oracle;
    available += x.budget;
    for (const key of ["current", "prior"] as const) {
      const value = x[key],
        t = key === "current" ? current : prior;
      if (value.reviews > x.oracle || value.paid > x.budget)
        throw new Error("Invalid coverage or cost in pair " + i);
      t.reviews += value.reviews;
      t.people += value.people;
      t.paid += value.paid;
      t.steps += value.steps;
      if (!value.reviews) t.empty++;
    }
    const d = x.current.reviews - x.prior.reviews;
    if (d > 0) win++;
    if (d < 0) loss++;
    sumSquares += d * d;
  }
  const delta = (current.reviews - prior.reviews) / scenarios;
  const se = Math.sqrt((sumSquares - scenarios * delta ** 2) / (scenarios * (scenarios - 1)));
  if (measure)
    console.info(
      "SCHEDULE STUDY",
      JSON.stringify({
        scenarios,
        available,
        current,
        prior,
        optimum,
        win,
        loss,
        pairedGain: delta,
        normal95: [delta - 1.96 * se, delta + 1.96 * se],
      }),
    );
  expect(current.reviews).toBeGreaterThan(prior.reviews);
  expect(current.empty).toBeLessThan(prior.empty);
  expect(delta - 1.96 * se).toBeGreaterThan(0);
}, 60000);
