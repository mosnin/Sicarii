import { randomUUID } from "node:crypto";
import { afterEach, describe, it, vi, expect } from "vitest";
import { prisma } from "@/lib/prisma";
import { rateLimitBackend, runEnvDoctor } from "@/lib/env-doctor";
import { takeWindow, readWindow, pruneRateWindows } from "@/lib/rate-windows";

const postgres = { POSTGRES_PRISMA_URL: "postgres://fixture" };
const upstash = {
  UPSTASH_REDIS_REST_URL: "https://fixture.invalid",
  UPSTASH_REDIS_REST_TOKEN: "fake-fixture-string",
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.doUnmock("@upstash/redis");
  vi.doUnmock("@/lib/rate-windows");
  vi.resetModules();
});
describe("shared limit selection and failures", () => {
  it("does not accidentally split one workspace across stores", () => {
    const production = { NODE_ENV: "production" };
    expect(rateLimitBackend({})).toBe("memory");
    expect(rateLimitBackend({ ...postgres })).toBe("memory");
    expect(rateLimitBackend(production)).toBe("unavailable");
    expect(rateLimitBackend({ ...production, ...postgres })).toBe("postgres");
    expect(rateLimitBackend({ ...production, ...postgres, ...upstash })).toBe("upstash");
    expect(rateLimitBackend({ ...production, ...postgres, UPSTASH_REDIS_REST_TOKEN: "partial" })).toBe(
      "unavailable",
    );
    expect(
      rateLimitBackend({ ...production, ...postgres, ...upstash, SCALAR_RATE_LIMIT_BACKEND: "postgres" }),
    ).toBe("postgres");
    expect(rateLimitBackend({ ...production, ...postgres, SCALAR_RATE_LIMIT_BACKEND: "memory" })).toBe(
      "unavailable",
    );
    expect(rateLimitBackend({ ...production, SCALAR_RATE_LIMIT_BACKEND: "postgres" })).toBe("unavailable");
    const check = runEnvDoctor(postgres).groups.find((g) => g.group === "Rate limiting")!.checks[0];
    expect(check.status).toBe("pass");
    expect(JSON.stringify(check)).not.toContain(postgres.POSTGRES_PRISMA_URL);
  });
  it("never charges a second backend after an ambiguous Redis response", async () => {
    vi.stubEnv("SCALAR_RATE_LIMIT_BACKEND", "upstash");
    for (const [k, v] of Object.entries(upstash)) vi.stubEnv(k, v);
    const failure = new Error("not-for-logs");
    const event = vi.spyOn(console, "error").mockImplementation(() => {});
    const count = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2).mockRejectedValue(failure);
    const get = vi.fn().mockResolvedValueOnce(1).mockRejectedValue(failure);
    vi.doMock("@upstash/redis", () => ({
      Redis: class {
        eval = count;
        get = get;
      },
    }));
    const limiter = await import("@/lib/rate-limit");
    expect(limiter.isDurableRateLimit()).toBe(true);
    const key = "test:" + randomUUID();
    expect(await limiter.checkRateLimit(key, 1)).toMatchObject({ success: true, remaining: 0 });
    expect(count).toHaveBeenCalledWith(
      expect.stringContaining("EXPIRE"),
      [expect.stringContaining("rl:" + key + ":")],
      [60],
    );
    expect(await limiter.peekRateLimit(key, 1)).toBeGreaterThan(0);
    expect((await limiter.checkRateLimit(key, 1)).success).toBe(false);
    expect((await limiter.checkRateLimit(key, 1)).success).toBe(false);
    expect((await limiter.checkRateLimit("health:" + key, 2)).success).toBe(true);
    expect((await limiter.checkRateLimit("unsubscribe:" + key, 2)).success).toBe(true);
    expect(await limiter.peekRateLimit(key, 1)).toBe(5);
    expect(event).toHaveBeenCalledTimes(1);
    const log = JSON.stringify(event.mock.calls);
    expect(log).not.toContain(key);
    expect(log).not.toContain(failure.message);
  });
  it("rejects mutations and does not block signed withdrawals on a storage error", async () => {
    vi.stubEnv("SCALAR_RATE_LIMIT_BACKEND", "postgres");
    vi.stubEnv("POSTGRES_PRISMA_URL", postgres.POSTGRES_PRISMA_URL);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fail = async () => {
      throw new Error("offline");
    };
    vi.doMock("@/lib/rate-windows", () => ({ takeWindow: fail, readWindow: fail }));
    const { checkRateLimit, peekRateLimit } = await import("@/lib/rate-limit");
    expect((await checkRateLimit("agent:test", 120)).success).toBe(false);
    expect(await peekRateLimit("agent:test", 120)).toBe(5);
    expect((await checkRateLimit("unsubscribe:demo", 1)).success).toBe(true);
    expect((await checkRateLimit("unsubscribe:demo", 1)).success).toBe(false);
    await expect(checkRateLimit("test", 0)).rejects.toThrow("positive");
    await expect(checkRateLimit("test", 1, 0)).rejects.toThrow("positive");
  });
});
it.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "consumes atomically, checks without charging and collects only expired windows",
  async () => {
    const key = "limit:" + randomUUID();
    const windowMs = [86400000, 80000000, 70123456].find((ms) => ms - (Date.now() % ms) > 180000)!;
    const size = 17;
    const seen = await Promise.all(Array.from({ length: 100 }, () => takeWindow(key, size, windowMs)));
    expect(new Set(seen.map((r) => r.resetAt)).size).toBe(1);
    expect(
      seen
        .filter((r) => r.success)
        .map((r) => r.remaining)
        .sort((a, b) => a - b),
    ).toEqual(Array.from({ length: size }, (_, i) => i));
    expect(await readWindow(key, size, windowMs)).toBeGreaterThan(0);
    expect(await readWindow(key, size + 1, windowMs)).toBeNull();
    const stored = await prisma.scalarRateWindow.findMany();
    expect(stored).toHaveLength(1);
    expect(stored[0].used).toBe(size);
    expect(stored[0].bucket).toMatch(/^[a-f0-9]{64}$/);
    expect(stored[0].bucket).not.toContain(key);
    const where = { bucket: stored[0].bucket };
    try {
      await prisma.scalarRateWindow.update({ where, data: { untilMs: BigInt(0) } });
      expect(await readWindow(key, size, windowMs)).toBeNull();
      expect(await takeWindow(key, size, windowMs)).toMatchObject({ success: true, remaining: size - 1 });
      expect(await pruneRateWindows()).toBe(0);
      await prisma.scalarRateWindow.update({ where, data: { untilMs: BigInt(0) } });
      const n = await Promise.all([pruneRateWindows(), pruneRateWindows()]);
      expect(n[0] + n[1]).toBe(1);
      expect(await prisma.scalarRateWindow.findUnique({ where })).toBeNull();
    } finally {
      await prisma.scalarRateWindow.deleteMany({ where });
    }
  },
  30000,
);
