// In-memory rate limiter behavior. No UPSTASH env vars are set in the test
// environment, so checkRateLimit takes the per-instance in-memory path.
import { describe, it, expect, vi, afterEach } from "vitest";
import { checkRateLimit, isDurableRateLimit } from "@/lib/rate-limit";

afterEach(() => {
  vi.useRealTimers();
});

describe("checkRateLimit (in-memory path)", () => {
  it("uses the in-memory limiter when Upstash is not configured", () => {
    expect(isDurableRateLimit()).toBe(false);
  });

  it("allows requests up to the limit, then blocks with remaining 0", async () => {
    const key = `t:limit:${Date.now()}`;
    const limit = 3;

    for (let i = 1; i <= limit; i++) {
      const res = await checkRateLimit(key, limit, 60_000);
      expect(res.success).toBe(true);
      expect(res.remaining).toBe(limit - i);
    }

    const blocked = await checkRateLimit(key, limit, 60_000);
    expect(blocked.success).toBe(false);
    expect(blocked.remaining).toBe(0);

    // Still blocked on subsequent calls within the same window.
    const stillBlocked = await checkRateLimit(key, limit, 60_000);
    expect(stillBlocked.success).toBe(false);
    expect(stillBlocked.remaining).toBe(0);
  });

  it("tracks separate keys independently", async () => {
    const a = `t:a:${Date.now()}`;
    const b = `t:b:${Date.now()}`;

    await checkRateLimit(a, 1, 60_000);
    const aBlocked = await checkRateLimit(a, 1, 60_000);
    expect(aBlocked.success).toBe(false);

    // Key b is untouched by a's consumption.
    const bFirst = await checkRateLimit(b, 1, 60_000);
    expect(bFirst.success).toBe(true);
    expect(bFirst.remaining).toBe(0);
  });

  it("resets in a new window after expiry", async () => {
    vi.useFakeTimers();
    const key = "t:window";
    const windowMs = 10_000;

    const first = await checkRateLimit(key, 1, windowMs);
    expect(first.success).toBe(true);
    const blocked = await checkRateLimit(key, 1, windowMs);
    expect(blocked.success).toBe(false);

    // Advance past the window; the next check starts a fresh window.
    // The module's setInterval cleanup timer also fires under fake timers,
    // which is fine: it only deletes already-expired entries.
    vi.advanceTimersByTime(windowMs + 1);

    const fresh = await checkRateLimit(key, 1, windowMs);
    expect(fresh.success).toBe(true);
    expect(fresh.remaining).toBe(0);
  });

  it("reports a resetAt at the end of the current window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const res = await checkRateLimit("t:resetAt", 5, 30_000);
    expect(res.resetAt).toBe(1_000_000 + 30_000);
  });
});

// ADR 0062: the refusal, the credential gate and body caps.
import {
  CREDENTIAL_FAILURES,
  cappedRequest,
  clientAddress,
  gateCredential,
  peekRateLimit,
  rateLimitedResponse,
} from "@/lib/rate-limit";

describe("the refusal (ADR 0062)", () => {
  it("is a 429 with Retry-After and the same wait in the body", async () => {
    const res = rateLimitedResponse(7.2);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("8");
    expect(await res.json()).toMatchObject({ error: "rate_limited", retryAfter: 8 });
    expect(await rateLimitedResponse(2, { rpcId: null }).json()).toMatchObject({ jsonrpc: "2.0", error: { code: -32029, data: { retryAfter: 2 } } });
  });

  it("counts an IPv6 caller by its /64", () => {
    const at = (ip: string) => clientAddress(new Request("https://x/", { headers: { "x-forwarded-for": ip } }));
    expect(at("2001:db8:5:6:1::1")).toBe(at("2001:db8:5:6:ffff::2"));
    expect(at("203.0.113.5, 10.0.0.1")).toBe("203.0.113.5");
  });

  it("peeks without counting", async () => {
    const key = `t:peek:${Date.now()}`;
    expect(await peekRateLimit(key, 1)).toBeNull();
    await checkRateLimit(key, 1);
    expect(await peekRateLimit(key, 1)).toBeGreaterThanOrEqual(1);
  });

  it("reads no body past its cap", async () => {
    expect(await cappedRequest(new Request("https://x/", { method: "POST", body: "abcd" }), 3)).toBeNull();
    expect(await (await cappedRequest(new Request("https://x/", { method: "POST", body: "abc" }), 3))!.text()).toBe("abc");
  });
});

describe("gateCredential", () => {
  it("counts failures per address and, once they are spent, answers a failure with the wait", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 8, 12, 0, 5));
    const req = new Request("https://x/api/mcp", { headers: { "x-forwarded-for": `198.51.100.${Date.now() % 250}` } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let lookups = 0;
    const fail = () => gateCredential(req, "mcp", async () => (lookups++, null));
    for (let i = 0; i < CREDENTIAL_FAILURES.limit; i++) expect(await fail()).toEqual({ ok: false });
    const refused = await fail();
    expect(refused.ok).toBe(false);
    expect((refused as { retryAfter?: number }).retryAfter).toBeGreaterThanOrEqual(1);
    expect(lookups).toBe(CREDENTIAL_FAILURES.limit + 1);
    await fail();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("ratelimit.tripped"))).toHaveLength(1);
    warn.mockRestore();
    // The address is shared (an office, a carrier NAT): a valid credential from it is still looked up and served.
    expect(await gateCredential(req, "mcp", async () => "principal")).toEqual({ ok: true, value: "principal" });
    // Another address is unaffected, and a credential that resolves is passed through.
    const other = new Request("https://x/api/mcp", { headers: { "x-forwarded-for": "192.0.2.200" } });
    expect(await gateCredential(other, "mcp", async () => "principal")).toEqual({ ok: true, value: "principal" });
  });
});

describe("/api/oauth/token (legacy) is limited per address", () => {
  it("answers 429 with Retry-After past 120 a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 8, 12, 5, 5));
    const { POST } = await import("@/app/api/oauth/token/route");
    const post = () => POST(new Request("https://x/api/oauth/token", { method: "POST", headers: { "x-forwarded-for": "192.0.2.77", "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=nope" }));
    for (let i = 0; i < 120; i++) expect((await post()).status).not.toBe(429);
    const refused = await post();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await refused.json()).toMatchObject({ error: "rate_limited" });
  });
});
