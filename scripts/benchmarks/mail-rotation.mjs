// Deterministic service model for the *first* turn of a selection.
// It complements the overlapping PostgreSQL tests. No transport, data
// store or wall clock is involved. All workspaces are backlogged.
import { strict as assert } from "node:assert";
import { pathToFileURL } from "node:url";

function stats(counts) {
  const sum = counts.reduce((a, b) => a + b, 0);
  const squares = counts.reduce((a, b) => a + b * b, 0);
  const total = counts.length;
  return {
    sum,
    covered: counts.filter((x) => x > 0).length,
    min: Math.min(...counts),
    max: Math.max(...counts),
    jain: squares ? Number(((sum * sum) / (total * squares)).toFixed(6)) : null,
  };
}

export function simulate({
  users,
  seed = 0,
  ticks = 288,
  variable = false,
  failLast = false,
  recover = false,
  cap = 100,
}) {
  for (const n of [users, ticks, cap]) assert.ok(Number.isInteger(n) && n >= 1 && n <= 50000);
  let random = seed >>> 0;
  function draw() {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return random / 4294967296;
  }
  const blank = () => Array(users).fill(0);
  const prefix = blank();
  const offers = blank();
  const reached = blank();
  const last = Array(users).fill(-1);
  let next = 0,
    visits = 0,
    missed = 0,
    firstCycle = null,
    resumed = 0,
    startedCycle = null,
    distinct = 0;
  let pending = [];
  function start(owner, tick) {
    if (!reached[owner]++) {
      distinct++;
      if (distinct === users) startedCycle = tick;
    }
  }
  for (let tick = 1; tick <= ticks; tick++) {
    // Randomly stop after one to all waves. A process may die after
    // persisting the last wave. Same number of slots for both policies.
    const slots = Math.min(users, cap, variable ? 4 * (1 + Math.floor(draw() * Math.ceil(cap / 4))) : cap);
    const rechecks = recover ? pending.splice(0, slots) : [];
    const fresh = slots - rechecks.length;
    const lost = failLast || (variable && draw() < 0.08) ? (((fresh || slots) - 1) % 4) + 1 : 0;
    missed += lost;
    resumed += rechecks.length;
    const group = new Set();
    for (let i = 0; i < slots; i++) {
      prefix[i]++;
      if (i < rechecks.length) {
        group.add(rechecks[i]);
        if (i < slots - lost) start(rechecks[i], tick);
        continue;
      }
      const owner = next;
      group.add(owner);
      next = (next + 1) % users;
      offers[owner]++;
      if (i < slots - lost) start(owner, tick);
      else if (recover) pending.push(owner);
      if (last[owner] !== -1) assert.equal(visits - last[owner], users);
      last[owner] = visits++;
      if (visits === users) firstCycle = tick;
    }
    assert.equal(group.size, slots);
  }
  const assigned = stats(offers),
    started = stats(reached);
  assert.equal(assigned.sum, visits);
  assert.equal(assigned.min, Math.floor(visits / users));
  assert.equal(assigned.max, Math.ceil(visits / users));
  assert.equal(assigned.covered, Math.min(users, visits));
  assert.equal(started.sum + missed, visits + resumed);
  assert.equal(stats(prefix).sum, visits + resumed);
  return {
    users,
    seed,
    ticks,
    cap,
    variable,
    firstCycle,
    startedCycle,
    missed,
    recover,
    resumed,
    fixedPrefix: stats(prefix),
    assigned,
    started,
  };
}

export function study() {
  const sets = [8, 211, 4000, 12000];
  const steady = sets.map((users) => simulate({ users }));
  const random = [false, true].flatMap((recover) =>
    sets.map((users) => {
      const runs = Array.from({ length: 128 }, (_, i) =>
        simulate({ users, variable: true, seed: i + 1, recover }),
      );
      const range = (fn) => [Math.min(...runs.map(fn)), Math.max(...runs.map(fn))];
      return {
        users,
        recover,
        runs: runs.length,
        allAssigned: runs.filter((r) => r.firstCycle !== null).length,
        firstCycleRange: range((r) => r.firstCycle ?? Infinity),
        startsRange: range((r) => r.started.covered),
        assignedJainRange: range((r) => r.assigned.jain),
        startedJainRange: range((r) => r.started.jain),
      };
    }),
  );
  const constantCrash = simulate({ users: 4000, failLast: true });
  // Worst case: crashing at the same wave can starve the same 160
  // workspaces forever despite a perfectly uniform assignment history.
  assert.equal(constantCrash.started.covered, 3840);
  assert.equal(constantCrash.assigned.covered, 4000);
  const withRecovery = simulate({ users: 4000, failLast: true, recover: true });
  assert.equal(withRecovery.started.covered, 4000);
  assert.equal(withRecovery.started.sum, constantCrash.started.sum);
  return { steady, random, constantCrash, withRecovery };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(study(), null, 2));
