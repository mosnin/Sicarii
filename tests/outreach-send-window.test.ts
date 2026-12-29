// Office hours in the recipient's zone: weekdays, DST, next opening, zone
// resolution and the certain-only location inference.
import { describe, it, expect } from "vitest";
import { inferZoneFromLocation, isInsideWindow, isWindowExempt, localParts, nextOpening, resolveZone, startOfLocalDay } from "@/lib/outreach/send-window";

const s = { sendWindowStart: 8, sendWindowEnd: 17, sendWindowDays: [1, 2, 3, 4, 5] };

describe("isInsideWindow", () => {
  it("is open at 9:00 on a weekday in the recipient's zone", () => {
    // Wed 2026-12-09 14:00 UTC = 09:00 New York (EST, UTC-5).
    expect(isInsideWindow(new Date(Date.UTC(2026, 11, 9, 14)), "America/New_York", s)).toBe(true);
    // Same instant is 06:00 in Los Angeles.
    expect(isInsideWindow(new Date(Date.UTC(2026, 11, 9, 14)), "America/Los_Angeles", s)).toBe(false);
  });

  it("end hour is exclusive", () => {
    // 17:00 New York.
    expect(isInsideWindow(new Date(Date.UTC(2026, 11, 9, 22)), "America/New_York", s)).toBe(false);
  });

  it("is closed on weekends", () => {
    // Sat 2026-12-12 15:00 UTC = 10:00 New York.
    expect(isInsideWindow(new Date(Date.UTC(2026, 11, 12, 15)), "America/New_York", s)).toBe(false);
  });

  it("follows DST: 08:00 New York is 12:00 UTC in summer and 13:00 UTC in winter", () => {
    expect(isInsideWindow(new Date(Date.UTC(2026, 6, 8, 12)), "America/New_York", s)).toBe(true);
    expect(isInsideWindow(new Date(Date.UTC(2026, 11, 9, 12)), "America/New_York", s)).toBe(false);
    expect(isInsideWindow(new Date(Date.UTC(2026, 11, 9, 13)), "America/New_York", s)).toBe(true);
  });
});

describe("nextOpening", () => {
  it("returns now when already open", () => {
    const now = new Date(Date.UTC(2026, 11, 9, 15));
    expect(nextOpening(now, "America/New_York", s)).toEqual(now);
  });

  it("from Friday evening jumps to Monday 08:00 local", () => {
    // Fri 2026-12-11 23:00 UTC = 18:00 New York. Mon 2026-12-14 08:00 EST = 13:00 UTC.
    expect(nextOpening(new Date(Date.UTC(2026, 11, 11, 23)), "America/New_York", s)).toEqual(new Date(Date.UTC(2026, 11, 14, 13)));
  });

  it("handles half-hour zones exactly", () => {
    // India is UTC+5:30: 08:00 IST = 02:30 UTC.
    const open = nextOpening(new Date(Date.UTC(2026, 11, 9, 0, 7)), "Asia/Kolkata", s)!;
    expect(open).toEqual(new Date(Date.UTC(2026, 11, 9, 2, 30)));
    expect(localParts(open, "Asia/Kolkata").hour).toBe(8);
  });

  it("opens on the right day across the spring DST jump", () => {
    // Sun 2026-03-08 is the US change. Mon 2026-03-09 08:00 EDT = 12:00 UTC.
    expect(nextOpening(new Date(Date.UTC(2026, 2, 7, 12)), "America/New_York", s)).toEqual(new Date(Date.UTC(2026, 2, 9, 12)));
  });

  it("is null when the window can never open", () => {
    expect(nextOpening(new Date(), "UTC", { ...s, sendWindowDays: [] })).toBeNull();
    expect(nextOpening(new Date(), "UTC", { ...s, sendWindowStart: 17, sendWindowEnd: 8 })).toBeNull();
  });
});

describe("zones", () => {
  it("resolves contact zone, then entity zone, then location, then default", () => {
    expect(resolveZone({ contactTimezone: "Europe/Paris", entityTimezone: "Asia/Tokyo", defaultTimezone: "UTC" })).toBe("Europe/Paris");
    expect(resolveZone({ contactTimezone: "Not/AZone", entityTimezone: "Asia/Tokyo", defaultTimezone: "UTC" })).toBe("Asia/Tokyo");
    expect(resolveZone({ contactLocation: "Berlin, Germany", defaultTimezone: "UTC" })).toBe("Europe/Berlin");
    expect(resolveZone({ entityLocation: "Austin, TX", defaultTimezone: "America/New_York" })).toBe("America/New_York");
  });

  it("infers only when certain", () => {
    expect(inferZoneFromLocation("San Francisco, CA 94105")).toBe("America/Los_Angeles");
    expect(inferZoneFromLocation("Brooklyn, NY")).toBe("America/New_York");
    expect(inferZoneFromLocation("Seattle, Washington, USA")).toBe("America/Los_Angeles");
    expect(inferZoneFromLocation("London, United Kingdom")).toBe("Europe/London");
    // Ambiguous or multi-zone: no guess.
    expect(inferZoneFromLocation("Toronto, CA")).toBeNull();
    expect(inferZoneFromLocation("Dallas, TX, USA")).toBeNull();
    expect(inferZoneFromLocation("Tbilisi, Georgia")).toBeNull();
    expect(inferZoneFromLocation("Sydney, Australia")).toBeNull();
    expect(inferZoneFromLocation("")).toBeNull();
  });

  it("replies and lead answers are never held by the window", () => {
    expect(isWindowExempt("REPLY")).toBe(true);
    expect(isWindowExempt("LEAD_ANSWER")).toBe(true);
    expect(isWindowExempt("COLD")).toBe(false);
  });

  it("finds local midnight, including on a DST day", () => {
    expect(startOfLocalDay(new Date(Date.UTC(2026, 11, 9, 15)), "America/New_York")).toEqual(new Date(Date.UTC(2026, 11, 9, 5)));
    // 2026-03-08 New York: midnight is still EST (UTC-5).
    expect(startOfLocalDay(new Date(Date.UTC(2026, 2, 8, 18)), "America/New_York")).toEqual(new Date(Date.UTC(2026, 2, 8, 5)));
  });
});

describe("Daily sending limits at local midnight",()=>{
  it.each([
    ["America/Santiago","2026-09-06T16:00:00Z","2026-09-06T04:00:00.000Z"],
    ["America/Havana","2026-03-08T16:00:00Z","2026-03-08T05:00:00.000Z"],
    ["America/Havana","2026-11-01T05:30:00Z","2026-11-01T04:00:00.000Z"],
    ["Australia/Lord_Howe","2026-10-04T09:00:00Z","2026-10-03T13:30:00.000Z"],
    ["Pacific/Apia","2011-12-30T15:00:00Z","2011-12-30T10:00:00.000Z"],
  ])("uses the first real instant of the day in %s at %s",(zone,at,expected)=>{
    expect(startOfLocalDay(new Date(at),zone).toISOString()).toBe(expected);
  });
});
