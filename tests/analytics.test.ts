import { describe, it, expect } from "vitest";
import { analyticsRange } from "@/lib/analytics-range";
import { assembleAnalyticsReport, type Inputs } from "@/lib/analytics/assemble";
import { compactReport } from "@/lib/analytics";
import { dailyFile } from "@/app/(dashboard)/analytics/format";
import { maxSends } from "@/lib/sales/outcomes/contract";

const now = new Date("2026-10-02T13:42:00.123Z");
const get = (query = "", asOf = now) => analyticsRange(new URLSearchParams(query), asOf);
describe("UTC reporting dates", () => {
  it("compares the current partial day against exactly the same prior duration", () => {
    const r = get();
    expect(r.from).toBe("2026-09-03");
    expect(r.to).toBe("2026-10-02");
    expect(r.days).toHaveLength(30);
    expect(r.end.toISOString()).toBe("2026-10-03T00:00:00.000Z");
    expect(r.stop).toEqual(now);
    expect(r.previousStart.toISOString()).toBe("2026-08-04T00:00:00.000Z");
    expect(r.previousStop.toISOString()).toBe("2026-09-02T13:42:00.123Z");
    expect(+r.stop - +r.start).toBe(+r.previousStop - +r.previousStart);
  });
  it("handles a leap day and a new UTC year", () => {
    const leap = get("from=2024-02-29&to=2024-02-29");
    expect(leap.days).toEqual(["2024-02-29"]);
    expect(leap.end.toISOString()).toBe("2024-03-01T00:00:00.000Z");
    expect(leap.previousStop).toEqual(leap.start);
    const midnight = get("from=2026-01-01&to=2026-01-01", new Date("2026-01-01T00:00:00Z"));
    expect(+midnight.previousStop).toBe(+midnight.previousStart);
    expect(midnight.previousStart.toISOString()).toBe("2025-12-31T00:00:00.000Z");
  });
  it.each([
    "from=2026-09-01",
    "to=2026-09-01",
    "from=2024-02-30&to=2024-03-01",
    "from=2026-09-02&to=2026-09-01",
    "from=2026-10-02&to=2026-10-03",
    "from=2026-01-01&to=2026-10-02",
    "from=2026-1-01&to=2026-01-02",
    "from=2026-09-02&from=2026-09-01&to=2026-09-06",
    "from=&to=",
  ])("refuses a bad selection %s", (q) => expect(() => get(q)).toThrow());
  it("has no missing or overlapping periods at any supported width", () => {
    const ms = 86400000;
    for (let day = 0; day < 366; day += 5) {
      const at = new Date(Date.UTC(2024, 0, 1 + day, day % 24, day % 60, 49, 917));
      for (let n = 1; n <= 90; n++) {
        const date = (offset: number) => new Date(+at - offset * ms).toISOString().slice(0, 10);
        const range = get("from=" + date(n - 1) + "&to=" + date(0), at);
        if (
          range.days.length !== n ||
          range.days[0] !== range.from ||
          range.days[n - 1] !== range.to ||
          +range.stop - +range.start !== +range.previousStop - +range.previousStart ||
          range.previousStop > range.start ||
          range.stop > at
        )
          throw new Error("Unequal activity exposure");
      }
    }
  });
});
function sample(n: number, replies = 0, unknown = 0): Inputs {
  return {
    counts: [{ day: "2026-09-10", kind: "sent", n, current: true }],
    credits: [],
    research: [],
    tasks: [],
    evidence: [
      {
        week: null,
        accepted: n,
        excluded: 0,
        observed: n,
        mature: n,
        unknown,
        replies,
        wins: replies,
        automated: 0,
        interested: 0,
        optOut: 0,
        repeats: 0,
        sameCompany: 0,
        broken: 0,
        ambiguous: 0,
        incomplete: 0,
        unlinked: 0,
        uncertain: 0,
        threadOnly: 0,
        bounces: 0,
        delayed: 0,
        underDay: 0,
        underWeek: 0,
      },
    ],
  };
}
describe("Direct reply bounds and reporting integrity", () => {
  it("contains every possible assignment of the unresolved outcomes", () => {
    const r = get();
    let checked = 0;
    for (let n = 1; n <= 25; n++)
      for (let seen = 0; seen <= n; seen++)
        for (let missing = 0; missing <= n - seen; missing++) {
          const report = assembleAnalyticsReport(r, 14, sample(n, seen, missing));
          const p = report.cohort.possible;
          if (!p || p.minimum !== seen || p.maximum !== seen + missing || p.denominator !== n)
            throw Error("Wrong limits");
          for (let actual = seen; actual <= seen + missing; actual++) {
            if (actual < p.minimum || actual > p.maximum) throw Error("Lost compatible outcome");
            checked++;
          }
        }
    expect(checked).toBe(23750);
  });
  it("distinguishes no eligible messages, unknowns and pending windows", () => {
    const compute = (rows: Inputs) => assembleAnalyticsReport(get(), 7, rows).cohort;
    expect(compute(sample(0))).toMatchObject({ state: "empty", possible: null });
    expect(compute(sample(8, 0, 8))).toMatchObject({
      state: "unknown",
      possible: { minimum: 0, maximum: 8 },
    });
    const open = sample(100);
    open.evidence[0].mature = 0;
    expect(compute(open)).toMatchObject({ state: "waiting", pending: 100, possible: null });
  });
  it("returns no partial rate if delivery evidence exceeds the bound", () => {
    const rows = sample(123456);
    rows.evidence[0].accepted = maxSends + 1;
    const r = assembleAnalyticsReport(get(), 14, rows);
    expect(compactReport(r, false).cohort).toEqual({
      state: "over_limit",
      unit: "message",
      horizonDays: 14,
      accepted: 123456,
      limit: maxSends,
    });
    expect(r.metrics.find((m) => m.id === "sent")?.value).toBe(123456);
  });
  it("rejects inconsistent population or money, including unsafe integers", () => {
    const rows = sample(12, 11, 2);
    expect(() => assembleAnalyticsReport(get(), 14, rows)).toThrow();
    const invalid = sample(10);
    invalid.research.push({
      current: true,
      requests: 2,
      delegated: true,
      micros: BigInt("9007199254740993"),
      invalid: 0,
    });
    expect(() => assembleAnalyticsReport(get(), 14, invalid)).toThrow();
  });
  it("exports only fixed column names, dates and bounded counts", () => {
    const r = assembleAnalyticsReport(get(), 14, sample(3, 1, 1));
    const csv = dailyFile(r).trim().split("\r\n");
    expect(csv).toHaveLength(31);
    expect(csv[0]).toBe(
      "date_utc,people,companies,opportunities,sent,initial,replies,positive,optOut,booked,credits",
    );
    expect(csv[8]).toBe("2026-09-10,0,0,0,3,0,0,0,0,0,0");
    r.days[0].day = "=malformed";
    expect(() => dailyFile(r)).toThrow();
  });
});
