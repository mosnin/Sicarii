import { describe, expect, it } from "vitest";
import { measurements, options, workloads } from "../scripts/release/scale.mjs";

const [workspace, campaigns, people, rotation] = workloads;
const clock = { median: 5, p95: 12.4, max: 17 };
const page = { n: 24, ...clock };
const scan = { samples: 20, ...clock };
const analytics = {
  n: 100000,
  comparisonMs: 2020,
  activityMs: 720,
  repeatMs: [2100, 1920],
  bytes: 15129,
  compact: 765,
  aboveLimit: 100001,
};
const outcomes = {
  limit: 100000,
  mixed: true,
  readings: [false, true, false].map((detail) => ({ detail, bytes: detail ? 1550 : 918, elapsed: 2000 })),
};
const records = {
  cardinality: 100000,
  results: { stable: page, label: page, filtered: page, dense: page },
  firstPage: [10, 20, 30],
  later: { n: 21, ...clock },
  preview: 20,
  apply: 22,
  race: 140,
  denied: 31,
};
const mail = {
  users: 5001,
  rows: 180000,
  selectionMs: 60,
  rowMs: 1950,
  offers: 500,
  headMs: scan,
  overviewMs: scan,
};
function partition(count: number, min: number, maximum: number, passes: number[]) {
  return { count, min, maximum, planningMs: 30, times: passes.map(() => 1500), passes };
}
const lanes = [
  partition(
    1,
    4000,
    4000,
    Array.from({ length: 8 }, (_, i) => 500 * (i + 1)),
  ),
  partition(8, 456, 549, [3910, 4000]),
  partition(16, 211, 275, [4000]),
  partition(32, 102, 159, [4000]),
];
function line(marker: string, value: unknown) {
  return marker + " " + JSON.stringify(value);
}
const lines = (groups: unknown[] = lanes, head: unknown = mail) =>
  [line("MAIL_LOAD", head), ...groups.map((v) => line("MAIL_PARTITIONS", v))].join("\r\n");

describe("release workload checks", () => {
  it("keeps the base rehearsal lightweight and keeps each database test on its own port", () => {
    expect(options([])).toEqual({ suite: false, scale: false });
    expect(options(["--scale"])).toEqual({ suite: false, scale: true });
    expect(options(["--scale", "--suite"])).toEqual({ suite: true, scale: true });
    expect(() => options(["--scale", "--scale"])).toThrow();
    expect(() => options(["--target"])).toThrow();
    expect(new Set(workloads.map((w) => w.port)).size).toBe(4);
    expect(workloads.some((w) => w.port === 55488)).toBe(false);
  });
  it("retains only aggregate evidence, in order, even with test runner output", () => {
    const noise = "stdout | REPORT\ncontact@example.invalid\n";
    for (const [w, entry] of [
      [workspace, analytics],
      [campaigns, outcomes],
      [people, records],
    ] as const) {
      const marker = w.markers[0];
      expect(measurements(w, noise + line(marker, entry) + "\n" + noise)).toEqual([{ marker, data: entry }]);
    }
    expect(measurements(rotation, lines()).map((r) => r.data)).toEqual([mail, ...lanes]);
  });
  it("requires all workloads to report actual fixed-scale results", () => {
    for (const entry of [
      { ...analytics, aboveLimit: undefined },
      { ...analytics, repeatMs: [100] },
      { ...analytics, compact: 15129 },
      { ...analytics, comparisonMs: true },
      { ...analytics, n: 1000 },
    ])
      expect(() => measurements(workspace, line("WORKSPACE_VOLUME", entry))).toThrow();
    for (const entry of [
      { ...outcomes, mixed: 1 },
      { ...outcomes, readings: outcomes.readings.slice(1) },
      { ...outcomes, readings: Array(3).fill(outcomes.readings[0]) },
    ])
      expect(() => measurements(campaigns, line("Campaign outcome volume", entry))).toThrow();
    for (const entry of [
      { ...records, denied: 32 },
      { ...records, firstPage: [] },
      { ...records, later: { n: 21, ...clock, p95: 20 } },
    ])
      expect(() => measurements(people, line("SCALAR RECORDS", entry))).toThrow();
  });
  it("rejects invalid, partial and duplicated coverage", () => {
    const valid = lines();
    for (const output of [
      "",
      valid + "\n" + valid,
      lines(lanes.slice(0, 3)),
      lines([...lanes].reverse()),
      lines(lanes, { ...mail, offers: 499 }),
      lines(lanes, { ...mail, overviewMs: { ...scan, median: -1 } }),
      ...[
        { passes: [3999] },
        { passes: [4000, 4000], times: [30, 40] },
        { count: 1 },
        { min: 200 },
        { maximum: 3000 },
        { times: [] },
      ].map((bad) => lines([...lanes.slice(0, 3), { ...lanes[3], ...bad }])),
      lines([lanes[0], { ...lanes[1], passes: [4000, 4000] }, ...lanes.slice(2)]),
    ])
      expect(() => measurements(rotation, output)).toThrow(/inconsistent/);
  });
  it("cannot copy unknown fields or parser diagnostics into the result or error", () => {
    for (const input of [
      lines(lanes, { ...mail, headMs: { ...scan, customerId: 117 } }),
      "MAIL_LOAD {customerId:117",
      lines(lanes, { ...mail, customerId: "abc" }),
      validWithUnexpectedMarker(),
      "MAIL_LOAD " + "a".repeat(5000),
    ]) {
      expect(() => measurements(rotation, input)).toThrow(
        "Missing or inconsistent results for rotation-load",
      );
    }
    function validWithUnexpectedMarker() {
      return lines() + "\n" + line("SCALAR RECORDS", records);
    }
  });
});
