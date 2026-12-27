// Numbers: the pure funnel math, zero-filled daily series, and day bucketing
// in the caller's zone.

import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { computeFunnel, daysInRange, fillSeries, parseNumbersRange, validTimeZone } from "@/lib/channels/numbers";

describe("computeFunnel", () => {
  it("gives each stage its rate from the previous stage and from the top", () => {
    const f = computeFunnel({ found: 200, verified_email: 120, emailed: 100, replied: 10, interested: 4, meeting: 2, won: 1 });
    expect(f.map((s) => s.stage)).toEqual(["found", "verified_email", "emailed", "replied", "interested", "meeting", "won"]);
    expect(f[0]).toEqual({ stage: "found", count: 200, fromPrevious: null, fromTop: 1 });
    expect(f[1]).toMatchObject({ count: 120, fromPrevious: 0.6, fromTop: 0.6 });
    expect(f[3]).toMatchObject({ count: 10, fromPrevious: 0.1, fromTop: 0.05 });
    expect(f[6]).toMatchObject({ count: 1, fromPrevious: 0.5, fromTop: 0.005 });
  });

  it("never divides by zero and fills missing stages with 0", () => {
    const f = computeFunnel({ emailed: 5 });
    expect(f[0]).toMatchObject({ count: 0, fromTop: null });
    expect(f[2]).toMatchObject({ count: 5, fromPrevious: null, fromTop: null });
    expect(f[3]).toMatchObject({ count: 0, fromPrevious: 0 });
  });
});

describe("series", () => {
  it("lists each day of the range in the zone", () => {
    const days = daysInRange(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-04T00:00:00Z"), "UTC");
    expect(days).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    // In New York the range starts on the evening of Nov 30.
    expect(daysInRange(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-02T00:00:00Z"), "America/New_York")).toEqual(["2026-11-30", "2026-12-01"]);
  });

  it("includes a midnight within the final partial hour",()=>{
    expect(daysInRange(new Date("2026-12-02T23:58Z"),new Date("2026-12-03T00:02Z"),"UTC")).toEqual(["2026-12-02","2026-12-03"]);
    expect(daysInRange(new Date("2026-12-02T23:58Z"),new Date("2026-12-03T00:00Z"),"UTC")).toEqual(["2026-12-02"]);
  });
  it("zero-fills days with no activity and sums rows", () => {
    const s = fillSeries(
      ["2026-12-01", "2026-12-02"],
      [
        { metric: "found", day: "2026-12-01", n: 3 },
        { metric: "found", day: "2026-12-01", n: 2 },
        { metric: "emailed", day: "2026-12-02", n: 7 },
        { metric: "replied", day: "2026-11-01", n: 9 },
      ],
    );
    expect(s).toEqual([
      { day: "2026-12-01", found: 5, emailed: 0, replied: 0, meetings: 0 },
      { day: "2026-12-02", found: 0, emailed: 7, replied: 0, meetings: 0 },
    ]);
  });
});

describe("inputs", () => {
  it("defaults to the last 30 days and caps the range", () => {
    const now = new Date("2026-12-09T00:00:00Z");
    const r = parseNumbersRange(null, null, now);
    expect((r.to.getTime() - r.from.getTime()) / 86_400_000).toBe(30);
    expect(() => parseNumbersRange("2024-01-01", "2026-01-01")).toThrow(/at most/);
    expect(() => parseNumbersRange("2026-02-01", "2026-01-01")).toThrow(/after/);
  });

  it("refuses an unknown zone", () => {
    expect(validTimeZone(undefined)).toBe("UTC");
    expect(() => validTimeZone("Nope/Zone")).toThrow(/Unknown time zone/);
  });
});
