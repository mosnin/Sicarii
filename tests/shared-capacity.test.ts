import { it, describe, expect } from "vitest";
import { shareCapacity, type Demand, type Supply } from "@/lib/sales/shared-capacity";

// Independent small-instance oracle. Place the next physical slot with
// every eligible team in turn. No residual graph or ratio heuristic here.
function exhaustive(demand: Demand[], supply: Supply[], workspace: number) {
  const senders = supply.flatMap((s) => Array.from({ length: s.room }, () => s.id));
  const used = demand.map(() => 0);
  let max = -1;
  let fairest: number[] = [];
  function walk(k: number, n: number) {
    if (n === workspace || k === senders.length) {
      if (n < max) return;
      const vector = used.map((count, i) => count / demand[i].target).sort((a, b) => a - b);
      const ix = vector.findIndex((a, i) => a !== fairest[i]);
      if (n > max || (ix !== -1 && vector[ix] > fairest[ix])) {
        max = n;
        fairest = vector;
      }
      return;
    }
    walk(k + 1, n);
    for (let i = 0; i < demand.length; i++) {
      if (used[i] === demand[i].target || !demand[i].mailboxIds.includes(senders[k])) continue;
      used[i]++;
      walk(k + 1, n + 1);
      used[i]--;
    }
  }
  walk(0, 0);
  return { max, fairest };
}

describe("Shared inbox capacity", () => {
  it("moves an early allocation off the only sender available to a second team", () => {
    const result = shareCapacity(
      [
        { id: "a", target: 1, mailboxIds: ["x", "y"] },
        { id: "b", target: 1, mailboxIds: ["x"] },
      ],
      [
        { id: "x", room: 1 },
        { id: "y", room: 1 },
      ],
      2,
    );
    expect(result.allocated).toBe(2);
    expect(result.rows.map((r) => r.assignment[0].mailboxId)).toEqual(["y", "x"]);
  });
  it("matches maximum volume and the lexicographically best sorted fill ratios on every three-by-three graph", () => {
    let scenarios = 0;
    for (let mask = 0; mask < 512; mask++)
      for (const targets of [
        [1, 1, 1],
        [1, 2, 3],
        [3, 2, 2],
      ])
        for (const limits of [
          [1, 1, 1],
          [0, 2, 1],
          [2, 1, 2],
        ])
          for (const cap of [1, 3, 5]) {
            const supply = limits.map((room, i) => ({ id: "m" + i, room }));
            const demand = targets.map((target, i) => ({
              id: "d" + i,
              target,
              mailboxIds: supply.flatMap((m, j) => (mask & (1 << (3 * i + j)) ? [m.id] : [])),
            }));
            const oracle = exhaustive(demand, supply, cap);
            const result = shareCapacity(demand, supply, cap);
            const fill = result.rows.map((r) => r.allocated / r.target).sort((a, b) => a - b);
            if (result.allocated !== oracle.max || fill.some((v, i) => v !== oracle.fairest[i]))
              throw Error(JSON.stringify({ mask, demand, supply, cap, oracle, result, fill }));
            for (const box of supply) {
              const used = result.rows
                .flatMap((r) => r.assignment)
                .reduce((s, a) => s + (a.mailboxId === box.id ? a.count : 0), 0);
              if (used > box.room) throw Error("A mailbox was counted twice");
            }
            for (const [i, r] of result.rows.entries()) {
              if (
                r.assignment.some((a) => !demand[i].mailboxIds.includes(a.mailboxId)) ||
                r.allocated !== r.assignment.reduce((n, a) => n + a.count, 0) ||
                r.allocated > r.target
              )
                throw Error("Broken assignment");
            }
            scenarios++;
          }
    expect(scenarios).toBe(13824);
  }, 15000);
  it("works at the full selection bound, independent of input ordering", () => {
    const senders = Array.from({ length: 32 }, (_, i) => ({ id: "m" + i, room: 750 }));
    const needs = Array.from({ length: 64 }, (_, i) => ({
      id: "team" + i,
      target: 500,
      mailboxIds: senders.map((m) => m.id),
    }));
    const result = shareCapacity(needs, senders, 30000);
    expect(result).toMatchObject({ target: 32000, allocated: 24000, gap: 8000, overlap: 8000 });
    expect(result.rows.every((v) => v.allocated === 375)).toBe(true);
    expect(shareCapacity(needs.reverse(), senders.reverse(), 30000)).toEqual(result);
  });
  it("never accepts non-integral or duplicate capacity", () => {
    expect(() => shareCapacity([], [], 1.5)).toThrow();
    expect(() =>
      shareCapacity(
        [],
        [
          { id: "m", room: 1 },
          { id: "m", room: 1 },
        ],
        10,
      ),
    ).toThrow();
    expect(() => shareCapacity([{ id: "a", target: Infinity, mailboxIds: [] }], [], 1)).toThrow();
  });
});
