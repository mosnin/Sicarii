import { z } from "zod";

// The four opt-in tests check different, fixed loopback ports. Never relax
// those guards or inherit a caller's database URL just to run the release gate.
export const workloads = [
  {
    name: "analytics-volume",
    port: 55492,
    env: { SCALAR_ANALYTICS_VOLUME: "100000" },
    markers: ["WORKSPACE_VOLUME"],
  },
  {
    name: "outcomes-volume",
    port: 55491,
    env: { SCALAR_OUTCOME_VOLUME: "100000", SCALAR_OUTCOME_MIXED: "1" },
    markers: ["Campaign outcome volume"],
  },
  {
    name: "records-scale",
    port: 55497,
    env: { SCALAR_MEASURE_RECORDS: "1" },
    markers: ["SCALAR RECORDS"],
  },
  {
    name: "rotation-load",
    port: 55495,
    env: { SCALAR_MEASURE_MAIL: "1" },
    markers: ["MAIL_LOAD", ...Array(4).fill("MAIL_PARTITIONS")],
  },
];

export function options(args) {
  if (new Set(args).size !== args.length || args.some((a) => !["--suite", "--scale"].includes(a)))
    throw Error("Use --suite, --scale, both or no options");
  return { suite: args.includes("--suite"), scale: args.includes("--scale") };
}

// Keep the report to an explicit set of measured fields, even inside arrays.
// Unknown fields, skipped tests, partial runs and duplicate reports must fail.
const duration = z.number().nonnegative();
const bytes = z.int().positive();
const clock = { median: duration, p95: duration, max: duration };
const sample = (fields) =>
  z.strictObject({ ...fields, ...clock }).refine((v) => v.median <= v.p95 && v.p95 <= v.max);
const records = sample({ n: z.literal(24) });
const mail = sample({ samples: z.literal(20) });
const reading = (detail) => z.strictObject({ detail: z.literal(detail), elapsed: duration, bytes });
const reports = new Map([
  [
    "WORKSPACE_VOLUME",
    z
      .strictObject({
        n: z.literal(100000),
        comparisonMs: duration,
        activityMs: duration,
        repeatMs: z.tuple([duration, duration]),
        bytes,
        compact: bytes,
        aboveLimit: z.literal(100001),
      })
      .refine((v) => v.compact < v.bytes),
  ],
  [
    "Campaign outcome volume",
    z.strictObject({
      limit: z.literal(100000),
      mixed: z.literal(true),
      readings: z.tuple([reading(false), reading(true), reading(false)]),
    }),
  ],
  [
    "SCALAR RECORDS",
    z.strictObject({
      cardinality: z.literal(100000),
      results: z.strictObject({ stable: records, label: records, filtered: records, dense: records }),
      firstPage: z.tuple([duration, duration, duration]),
      later: sample({ n: z.literal(21) }),
      preview: duration,
      apply: duration,
      race: duration,
      denied: z.literal(31),
    }),
  ],
  [
    "MAIL_LOAD",
    z.strictObject({
      users: z.literal(5001),
      rows: z.literal(180000),
      offers: z.literal(500),
      selectionMs: duration,
      rowMs: duration,
      headMs: mail,
      overviewMs: mail,
    }),
  ],
  [
    "MAIL_PARTITIONS",
    z
      .strictObject({
        count: z.int().positive(),
        min: z.int().positive(),
        maximum: z.int().positive(),
        planningMs: duration,
        times: z.array(duration).max(8),
        passes: z.array(z.int().positive()).max(8),
      })
      .refine(
        ({ count, min, maximum, times, passes }) =>
          min * count <= 4000 &&
          maximum * count >= 4000 &&
          times.length === passes.length &&
          passes.length === Math.ceil(maximum / 500) &&
          passes.at(-1) === 4000 &&
          passes.every((total, index) => {
            const delta = total - (index === 0 ? 0 : passes[index - 1]);
            return delta > 0 && delta <= count * 500;
          }),
      ),
  ],
]);

export function measurements(workload, output) {
  const invalid = () => Error("Missing or inconsistent results for " + workload.name);
  const found = [];
  for (const line of output.split(/\r?\n/)) {
    const marker = [...reports.keys()].find((name) => line.startsWith(name + " "));
    if (!marker) continue;
    if (marker !== workload.markers[found.length] || line.length > 4096) throw invalid();
    // Do not include test output or parser diagnostics in a release summary.
    let report;
    try {
      report = reports.get(marker).safeParse(JSON.parse(line.slice(marker.length + 1)));
    } catch {
      throw invalid();
    }
    if (!report.success) throw invalid();
    if (marker === "MAIL_PARTITIONS" && report.data.count !== [1, 8, 16, 32][found.length - 1])
      throw invalid();
    found.push({ marker, data: report.data });
  }
  if (found.length !== workload.markers.length || !found.length) throw invalid();
  return found;
}
