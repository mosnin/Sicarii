// Caps and warmup: the ramp, the per-inbox ceiling, the global ceiling, which
// kinds count, and picking the inbox with the most room.
import { describe, it, expect } from "vitest";
import { countsTowardCap, effectiveDailyCap, globalRoomToday, inboxRoomToday, pickInbox, warmupDays } from "@/lib/outreach/warmup";

const day = 86_400_000;
const start = new Date(Date.UTC(2026, 11, 1, 15));

describe("warmup", () => {
  it("ramps from warmupStartSends by warmupDailyIncrease per day, capped at dailyCap", () => {
    const inbox = { dailyCap: 30, warmupStartedAt: start, warmupStartSends: 5, warmupDailyIncrease: 2 };
    expect(effectiveDailyCap(inbox, start)).toBe(5);
    expect(effectiveDailyCap(inbox, new Date(start.getTime() + 3 * day))).toBe(11);
    expect(effectiveDailyCap(inbox, new Date(start.getTime() + 100 * day))).toBe(30);
  });

  it("uses the full dailyCap when not warming up", () => {
    expect(effectiveDailyCap({ dailyCap: 30, warmupStartedAt: null, warmupStartSends: 5, warmupDailyIncrease: 2 }, start)).toBe(30);
  });

  it("counts days on day lines, never negative", () => {
    expect(warmupDays(start, new Date(start.getTime() - day))).toBe(0);
    expect(warmupDays(new Date(Date.UTC(2026, 11, 1, 23)), new Date(Date.UTC(2026, 11, 2, 1)))).toBe(1);
  });

  it("room never goes negative", () => {
    const inbox = { dailyCap: 10, warmupStartedAt: null, warmupStartSends: 5, warmupDailyIncrease: 2 };
    expect(inboxRoomToday(inbox, 12, start)).toBe(0);
    expect(globalRoomToday(50, 60)).toBe(0);
    expect(globalRoomToday(50, 20)).toBe(30);
  });

  it("only cold-type sends count; replies and lead answers never do", () => {
    expect(countsTowardCap("COLD")).toBe(true);
    expect(countsTowardCap("FOLLOW_UP")).toBe(true);
    expect(countsTowardCap("BREAKUP")).toBe(true);
    expect(countsTowardCap("REPLY")).toBe(false);
    expect(countsTowardCap("LEAD_ANSWER")).toBe(false);
  });
});

describe("pickInbox", () => {
  const box = (id: string, sentToday: number, campaignIds: string[] = [], dailyCap = 30) => ({
    id,
    sentToday,
    campaignIds,
    dailyCap,
    warmupStartedAt: null,
    warmupStartSends: 5,
    warmupDailyIncrease: 2,
  });

  it("picks the inbox with the most room", () => {
    expect(pickInbox([box("a", 20), box("b", 5)], null, start)?.id).toBe("b");
  });

  it("skips full inboxes and returns null when all are full", () => {
    expect(pickInbox([box("a", 30), box("b", 29)], null, start)?.id).toBe("b");
    expect(pickInbox([box("a", 30)], null, start)).toBeNull();
  });

  it("respects campaign limits", () => {
    const boxes = [box("only-c1", 0, ["c1"]), box("any", 25)];
    expect(pickInbox(boxes, "c2", start)?.id).toBe("any");
    expect(pickInbox(boxes, "c1", start)?.id).toBe("only-c1");
    expect(pickInbox(boxes, null, start)?.id).toBe("any");
  });
});
