import { describe, it, expect, vi } from "vitest";
import { laneLimits, laneName, validatePlan } from "@/lib/outreach/partitions";
import { evaluate } from "../scripts/benchmarks/delivery-capacity.mjs";

describe("delivery capacity", () => {
  it("holds per-workspace limits fixed and bounds each dispatch", () => {
    for (const count of [1, 2, 4, 8, 16, 32]) {
      const per = laneLimits({ count, index: count - 1 });
      expect(per.perTenant).toBe(20);
      expect(per.tenantLimit).toBe(500);
      expect(count * per.attempts).toBe(Math.max(2000, 500 * count));
    }
    expect(laneName("delivery", { count: 1, index: 0 })).toBe("delivery");
    expect(laneName("delivery", { count: 8, index: 0 })).not.toBe(
      laneName("delivery", { count: 4, index: 0 }),
    );
    expect(() => laneName("claim", { count: 2, index: 1 })).toThrow();
    for (const count of [0, 3, 64, 8.5, NaN])
      expect(() => laneName("delivery", { count, index: 0 })).toThrow();
    vi.stubEnv("SCALAR_DELIVERY_LANES", "8");
    try {
      expect(() => validatePlan({ count: 8, active: [0, 3, 7] }, 8)).not.toThrow();
      for (const active of [[8], [1, 1], [1.2], [-1]])
        expect(() => validatePlan({ count: 8, active }, 8)).toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("charges only active steps and distinguishes repeated checks from distinct owners", () => {
    const input = Array.from({ length: 4096 }, (_, id) => ({ id, bucket: id % 32, ms: [50, 50] }));
    expect(evaluate(input, 1)).toMatchObject({ steps: 2, started: 1000, distinct: 1000 });
    expect(evaluate(input, 4)).toMatchObject({ steps: 8, started: 4000, distinct: 4000 });
    expect(evaluate(input, 8)).toMatchObject({ steps: 16, started: 8000, distinct: 4096 });
    expect(evaluate(input.slice(0, 2), 32)).toMatchObject({ steps: 4, started: 4, distinct: 2 });
    for (const row of input) row.ms = [50000, 50000];
    expect(evaluate(input, 32)).toMatchObject({ steps: 64, started: 256, distinct: 256, spills: 64 });
  });
});
