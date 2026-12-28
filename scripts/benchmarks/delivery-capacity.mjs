// Bounded primary-check simulation. Every workspace stays eligible.
// No customer inputs, network calls or providers. Run with --systems for
// a Systems Pro bounds packet, or --incident for a degraded dependency.
import { strict as assert } from "node:assert";
import { pathToFileURL } from "node:url";

const widths = [1, 2, 4, 8, 16, 32];
const population = 4000;
const budget = 40000;

// Draw the same placement and service times before comparing any designs.
// The lane label stands in for the low five bits of PostgreSQL hashtext.
// An attempt lasts for a uniform jitter plus an occasional long tail.
// Durations are explicit stress assumptions in milliseconds.
const regimes = {
  local: [15, 65, 0.005, 400],
  mixed: [80, 220, 0.01, 900],
  slower: [220, 620, 0.03, 1100],
  outage: [800, 1800, 0.12, 4800],
};
function demand(seed, regime) {
  let state = seed;
  const next = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const [min, max, tail, wait] = regimes[regime];
  function sample() {
    return min + Math.floor(next() * (max - min + 1)) + (next() < tail ? wait : 0);
  }
  return Array.from({ length: population }, (_, id) => ({
    id,
    bucket: Math.floor(32 * next()),
    ms: [sample(), sample()],
  }));
}

export function evaluate(owners, width) {
  assert.ok(widths.includes(width));
  const lanes = Array.from({ length: width }, () => []);
  for (const row of owners) lanes[row.bucket & (width - 1)].push(row);
  const reached = new Set();
  let steps = 0;
  let started = 0;
  let spills = 0;
  let worstMs = 0;
  for (const group of lanes) {
    if (!group.length) continue;
    let cursor = 0;
    for (let tick = 0; tick < 2; tick++) {
      steps++;
      let time = 0,
        remaining = Math.min(500, group.length);
      while (remaining > 0 && time < budget) {
        // A SQL choice and a short ID read. The four visits proceed
        // together. Waiting for the slowest member starts the next wave.
        time += 6;
        if (time >= budget) break;
        let duration = 0;
        const size = Math.min(remaining, 4);
        for (let j = 0; j < size; j++) {
          const row = group[cursor];
          cursor = (cursor + 1) % group.length;
          reached.add(row.id);
          started++;
          duration = Math.max(duration, row.ms[tick]);
        }
        remaining -= size;
        time += duration;
      }
      if (remaining) spills++;
      worstMs = Math.max(worstMs, time);
    }
  }
  return { width, steps, peak: 4 * width, started, distinct: reached.size, spills, worstMs };
}

export function compare(start = 1, seeds = 32, incident = false) {
  const worlds = [];
  const stats = [];
  for (const regime of Object.keys(regimes)) {
    const rows = widths.map((width) => ({
      width,
      covered: 0,
      minimum: population,
      maximum: 0,
      starts: 0,
      peakMs: 0,
    }));
    for (let seed = start; seed < start + seeds; seed++) {
      const owners = demand(seed, regime);
      const paths = [];
      for (const r of rows) {
        const sample = evaluate(owners, r.width);
        if (sample.distinct === owners.length) {
          r.covered++;
          paths.push({ actions: ["width-" + r.width], usage: [sample.steps, sample.peak] });
        }
        r.minimum = Math.min(r.minimum, sample.distinct);
        r.maximum = Math.max(r.maximum, sample.distinct);
        r.starts += sample.started;
        r.peakMs = Math.max(r.peakMs, sample.worstMs);
      }
      // The operator chooses a single width before observing future
      // provider time. The outage is reserved as a separate boundary.
      if (incident || regime !== "outage") worlds.push({ seen: ["4000-backlogged"], paths });
    }
    stats.push({ regime, rows });
  }
  return { stats, packet: { schema: "systems.bounds.v1", limits: [64, 128], worlds } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = compare(
    process.argv.includes("--holdout") ? 1025 : 1,
    32,
    process.argv.includes("--incident"),
  );
  console.log(JSON.stringify(process.argv.includes("--systems") ? result.packet : result.stats));
}
