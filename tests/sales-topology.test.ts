import { it, expect } from "vitest";
import { topology, planWork, type OpenTask } from "@/lib/sales/topology";

const now = new Date("2026-12-26T00:00:00Z");
function task(id: string, parents: string[] = [], estimateSeconds: number | null = 1): OpenTask {
  return { id, parents, estimateSeconds, state: parents.length ? "waiting" : "ready", dueAt: null };
}
it("refuses missing parents, cycles, ambiguous edges and repeated keys", () => {
  expect(() => topology([task("x", ["y"])])).toThrow("not found");
  expect(() => topology([task("x", ["x"])])).toThrow("cycle");
  expect(() => topology([task("x", ["y"]), task("y", ["z"]), task("z", ["x"])])).toThrow("cycle");
  expect(() => topology([task("x", ["y", "y"]), task("y")])).toThrow("more than once");
  expect(() => topology([task("x"), task("x")])).toThrow("Duplicate");
});
it("counts overlap of holds once and separates time estimates from step counts", () => {
  const items = [task("q", ["a", "b"], 4), task("r", ["q"], 3), task("a", [], 1), task("b", [], 2)];
  items[2].state = items[3].state = "held";
  items[0].dueAt = new Date(+now + 5000);
  items[1].dueAt = new Date(+now - 1);
  const before = planWork(items, 2, now);
  expect(before).toMatchObject({
    path: ["b", "q", "r"],
    holds: 2,
    blocked: 2,
    open: 4,
    estimated: 4,
    unit: "seconds",
    total: 10,
    critical: 9,
    impossibleDeadlines: 2,
    overdue: 1,
  });
  expect(before.options[1]).toEqual({ slots: 2, lower: 9, schedule: 9 });
  items[0].estimateSeconds = null;
  expect(planWork(items, 1, now)).toMatchObject({
    unit: "steps",
    critical: 3,
    total: 4,
    estimated: 3,
    impossibleDeadlines: null,
  });
  expect(planWork([], 64, now).options.every((row) => row.schedule === 0)).toBe(true);
  expect(() => planWork(items, 0, now)).toThrow("slots");
});

// Exact unit-duration precedence scheduling. Branch over every nonempty
// subset of currently eligible jobs. Deliberately allows idle slots.
function optimum(tasks: OpenTask[], slots: number) {
  const deps = tasks.map((t) => t.parents.reduce((n, p) => n | (1 << Number(p)), 0));
  const all = (1 << tasks.length) - 1;
  const memo = new Map<number, number>([[all, 0]]);
  function search(done: number): number {
    const hit = memo.get(done);
    if (hit !== undefined) return hit;
    let eligible = 0;
    for (let i = 0; i < tasks.length; i++) {
      if (!(done & (1 << i)) && (done & deps[i]) === deps[i]) eligible |= 1 << i;
    }
    let best = Infinity;
    for (let take = eligible; take; take = (take - 1) & eligible) {
      let pop = 0;
      for (let n = take; n; n &= n - 1) pop++;
      if (pop <= slots) best = Math.min(best, 1 + search(done | take));
    }
    memo.set(done, best);
    return best;
  }
  return search(0);
}
it("brackets the exact optimum for all 1024 labeled five-job forward graphs", () => {
  for (let mask = 0; mask < 1024; mask++) {
    let bit = 0;
    const tasks = Array.from({ length: 5 }, (_, i) => {
      const parents: string[] = [];
      for (let p = 0; p < i; p++) if ((1 << bit++) & mask) parents.push(String(p));
      return task(String(i), parents);
    });
    for (const row of planWork(tasks, 3, now).options) {
      const exact = optimum(tasks, row.slots);
      if (row.lower > exact || exact > row.schedule) throw new Error("Mismatch at graph " + mask);
    }
  }
});
it("obeys the list scheduling bound across 10000 reproducible weighted graphs", () => {
  let state = 39491;
  const next = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = 0; i < 10000; i++) {
    const tasks = Array.from({ length: Math.floor(2 + next() * 35) }, (_, index) => {
      const parents: string[] = [];
      for (let j = 0; j < index; j++) if (next() < 0.14) parents.push(String(j));
      return task(String(index), parents, 1 + Math.floor(next() * 86400));
    });
    const plan = planWork(tasks, Math.ceil(next() * 63) + 1, now);
    for (const { slots, lower, schedule } of plan.options) {
      // Graham's bound follows by splitting busy work and the final chain.
      if (lower > schedule || slots * schedule > plan.total + (slots - 1) * plan.critical)
        throw new Error("Weighted schedule invariant failed at seed index " + i);
    }
  }
}, 30000);
it("plans a deep chain and a wide frontier without recursion", () => {
  for (const connected of [true, false]) {
    const count = 10000;
    const tasks = Array.from({ length: count }, (_, i) =>
      task(String(i), i && connected ? [String(i - 1)] : []),
    );
    const plan = planWork(tasks.reverse(), 64, now);
    expect(plan.pathLength).toBe(connected ? count : 1);
    expect(plan.path.length).toBeLessThanOrEqual(12);
    expect(plan.options.at(-1)?.schedule).toBe(connected ? count : Math.ceil(count / 64));
  }
}, 10000);
