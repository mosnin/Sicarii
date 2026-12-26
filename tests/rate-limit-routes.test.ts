// The 429s outside /api/mcp (ADR 0062): the AgentPhone and Clerk webhooks look
// the credential up first and serve a valid one from any address, and x402 and
// the app routes answer with the exact wait.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Webhook } from "svix";
import { CREDENTIAL_FAILURES } from "@/lib/rate-limit";

const VALID_KEY = "a".repeat(64);
const findFirst = vi.fn(async (arg: { where: { voiceInboundSecret: string } }) =>
  arg.where.voiceInboundSecret === VALID_KEY ? { id: `u_${VALID_KEY.length}`, voiceEnabled: true, agentPhoneApiKey: "k" } : null,
);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findFirst: (arg: { where: { voiceInboundSecret: string } }) => findFirst(arg), upsert: async () => ({}), findUnique: async () => null },
    activity: { create: async () => ({}) },
  },
}));
vi.mock("@/lib/voice-intent", () => ({ voiceIntent: async () => ({ speech: "ok", intent: "test" }) }));
const user = { id: "u_x402" };
vi.mock("@/lib/auth-utils", () => ({ resolveRequestUser: async () => user }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 8, 13, 0, 20));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function expectRefusal(res: Response, wait: number) {
  expect(res.status).toBe(429);
  expect(res.headers.get("retry-after")).toBe(String(wait));
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toMatchObject({ retryAfter: wait });
}

describe("/api/webhooks/agentphone", () => {
  const call = (key: string, ip: string) =>
    new NextRequest(`https://x/api/webhooks/agentphone?key=${key}`, { method: "POST", headers: { "x-forwarded-for": ip }, body: "{}" });

  it("refuses failing keys from an address past the limit, and serves a valid key from it", async () => {
    const { POST } = await import("@/app/api/webhooks/agentphone/route");
    for (let i = 0; i < CREDENTIAL_FAILURES.limit; i++) expect((await POST(call("b".repeat(64), "203.0.113.40"))).status).toBe(401);
    vi.setSystemTime(Date.UTC(2026, 11, 8, 13, 0, 40));
    await expectRefusal(await POST(call("b".repeat(64), "203.0.113.40")), 40);
    const ok = await POST(call(VALID_KEY, "203.0.113.40"));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true });
  });

  it("limits a valid key to 30 calls a minute with the exact wait", async () => {
    const { POST } = await import("@/app/api/webhooks/agentphone/route");
    vi.setSystemTime(Date.UTC(2026, 11, 8, 13, 1, 45));
    for (let i = 0; i < 30; i++) expect((await POST(call(VALID_KEY, `198.51.100.${i}`))).status).toBe(200);
    vi.setSystemTime(Date.UTC(2026, 11, 8, 13, 2, 30));
    await expectRefusal(await POST(call(VALID_KEY, "198.51.100.200")), 15);
  });
});

describe("/api/webhooks/clerk", () => {
  const secret = `whsec_${Buffer.from("test-secret-for-rate-limits").toString("base64")}`;
  beforeEach(() => {
    process.env.CLERK_WEBHOOK_SECRET = secret;
  });
  const delivery = (ip: string, signed: boolean) => {
    const body = JSON.stringify({ type: "user.deleted", data: { id: "user_1" } });
    const id = `msg_${Math.random().toString(36).slice(2)}`;
    const at = new Date();
    const signature = signed ? new Webhook(secret).sign(id, at, body) : "v1,bm90LWEtc2lnbmF0dXJl";
    return new Request("https://x/api/webhooks/clerk", {
      method: "POST",
      headers: { "x-forwarded-for": ip, "svix-id": id, "svix-timestamp": String(Math.floor(at.getTime() / 1000)), "svix-signature": signature },
      body,
    });
  };

  it("refuses bad signatures from an address past the limit, and serves a signed delivery from it", async () => {
    vi.stubEnv("SCALAR_LEGACY_SYNC", "1");
    const { POST } = await import("@/app/api/webhooks/clerk/route");
    vi.setSystemTime(Date.UTC(2026, 11, 8, 13, 2, 10));
    for (let i = 0; i < CREDENTIAL_FAILURES.limit; i++) expect((await POST(delivery("203.0.113.41", false))).status).toBe(401);
    vi.setSystemTime(Date.UTC(2026, 11, 8, 13, 2, 20));
    await expectRefusal(await POST(delivery("203.0.113.41", false)), 50);
    expect((await POST(delivery("203.0.113.41", true))).status).toBe(200);
  });
});

describe("x402 and app routes", () => {
  it("answer with the exact wait and the contract body", async () => {
    const { POST } = await import("@/app/api/x402/topup/route");
    vi.setSystemTime(Date.UTC(2026, 11, 8, 13, 3, 7));
    const topup = () => POST(new NextRequest("https://x/api/x402/topup", { method: "POST", body: "{}" }));
    for (let i = 0; i < 30; i++) expect((await topup()).status).not.toBe(429);
    vi.setSystemTime(Date.UTC(2026, 11, 8, 13, 3, 14));
    const refused = await topup();
    await expectRefusal(refused.clone(), 53);
    expect(await refused.json()).toMatchObject({ error: "rate_limited" });

    const { rateLimitedResponse } = await import("@/lib/rate-limit");
    const shown = rateLimitedResponse(12, { message: "Too many requests" });
    expect(await shown.json()).toEqual({ error: "Too many requests", code: "rate_limited", retryAfter: 12 });
  });
});
