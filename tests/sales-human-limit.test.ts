import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { salesLimit } from "@/lib/sales/human-limit";

describe("Human sales allowances", () => {
  const owner = { userId: "team", actorId: "one", admin: true };
  const teammate = { ...owner, actorId: "two", admin: false };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 9, 14, 12));
  });
  afterEach(() => vi.useRealTimers());
  it("separates another person's refusals, active work and emergency pauses from the shared payment counter", async () => {
    for (let i = 0; i < 40; i++) {
      await expect(salesLimit(teammate, "buy")).rejects.toMatchObject({ status: 403 });
      expect(await salesLimit(teammate, "claim")).toBeUndefined();
      expect(await salesLimit(owner, i % 2 ? "approve_research_plan" : "accounts")).toBeUndefined();
    }
    vi.setSystemTime(Date.UTC(2026, 9, 14, 12, 0, 28));
    expect((await salesLimit(teammate, "report"))?.status).toBe(429);
    expect(await salesLimit(owner, "claim")).toBeUndefined();
    expect(await salesLimit(teammate, "pause_research_plan")).toBeUndefined();
    expect(await salesLimit(owner, "pause_research_plan")).toBeUndefined();
    const limited = await salesLimit({ ...teammate, admin: true }, "buy");
    expect(limited?.status).toBe(429);
    expect(limited?.headers.get("retry-after")).toBe("32");
    expect(await limited?.json()).toEqual({
      code: "rate_limited",
      retryAfter: 32,
      error: "Try again in 32 seconds.",
    });
    expect(await salesLimit({ ...owner, userId: "unrelated" }, "buy")).toBeUndefined();
    vi.setSystemTime(Date.UTC(2026, 9, 14, 12, 1));
    expect(await salesLimit(owner, "prospects")).toBeUndefined();
  });
  it("defaults new actions to the restricted group", async () => {
    await expect(salesLimit(teammate, "new_tool")).rejects.toMatchObject({ status: 403 });
  });
});
