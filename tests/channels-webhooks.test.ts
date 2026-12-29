// Signed webhooks: the signature receivers verify, the retry schedule
// (1m, 5m, 30m, 2h, 6h, 12h, 24h after queueing, then give up), and one drain
// pass against a fake endpoint.

import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { webhookDelivery: { findMany: db.findMany, updateMany: db.updateMany, update: db.update } },
}));
vi.mock("@/lib/ssrf", async (orig) => ({ ...(await orig<typeof import("@/lib/ssrf")>()), resolvesToPublicIp: async () => true }));

process.env.MAILBOX_SECRET_KEY = "a".repeat(64);

import { MAX_ATTEMPTS, RETRY_OFFSETS_MS, deliverDueWebhooks, nextAttemptAfter, signPayload, verifySignature } from "@/lib/channels/webhooks";
import { seal } from "@/lib/outreach/secret-box";

describe("signature", () => {
  it("is t=<unix>,v1=<hex HMAC-SHA256 of t.body> and verifies", () => {
    const body = JSON.stringify({ event: "lead.created", data: { id: "c1" } });
    const sig = signPayload("whsec_test", body, 1_765_000_000);
    expect(sig).toMatch(/^t=1765000000,v1=[0-9a-f]{64}$/);
    expect(verifySignature("whsec_test", body, sig, 1_765_000_010)).toBe(true);
  });

  it("rejects a changed body, a wrong secret, and an old timestamp", () => {
    const body = '{"a":1}';
    const sig = signPayload("s", body, 1000);
    expect(verifySignature("s", '{"a":2}', sig, 1000)).toBe(false);
    expect(verifySignature("other", body, sig, 1000)).toBe(false);
    expect(verifySignature("s", body, sig, 1000 + 301)).toBe(false);
    expect(verifySignature("s", body, "garbage", 1000)).toBe(false);
  });
});

describe("retry schedule", () => {
  const queued = new Date("2026-12-09T00:00:00Z");
  it("retries 7 times at the listed offsets from queueing, then gives up", () => {
    const minutes = [1, 5, 30, 120, 360, 720, 1440];
    expect(RETRY_OFFSETS_MS.map((ms) => ms / 60_000)).toEqual(minutes);
    expect(MAX_ATTEMPTS).toBe(8);
    for (let attempts = 1; attempts <= 7; attempts++) {
      const at = nextAttemptAfter(attempts, queued, queued)!;
      expect((at.getTime() - queued.getTime()) / 60_000).toBe(minutes[attempts - 1]);
    }
    expect(nextAttemptAfter(8, queued, queued)).toBeNull();
  });

  it("never schedules a retry in the past when the drain runs late", () => {
    const late = new Date(queued.getTime() + 3 * 3_600_000);
    expect(nextAttemptAfter(2, queued, late)!.getTime()).toBe(late.getTime());
  });
});

describe("deliverDueWebhooks", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  const row = (attempts: number) => ({
    id: "d1",
    endpointId: "e1",
    event: "meeting.booked",
    payload: { event: "meeting.booked", data: { meetingId: "m1" } },
    attempts,
    nextAttemptAt: now,
    createdAt: new Date(now.getTime() - 60_000),
    endpoint: { url: "https://hooks.example.com/scalar", secret: seal("whsec_live"), active: true },
  });

  beforeEach(() => {
    db.findMany.mockReset();
    db.update.mockReset().mockResolvedValue({});
    db.updateMany.mockReset().mockResolvedValue({ count: 1 });
  });

  it("signs the POST and marks a 2xx delivered", async () => {
    db.findMany.mockResolvedValue([row(0)]);
    const fetcher = vi.fn(async () => new Response("ok", { status: 200 }));
    const r = await deliverDueWebhooks({ now, fetcher: fetcher as unknown as typeof fetch });
    expect(r).toMatchObject({ delivered: 1, failed: 0 });
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const h = init.headers as Record<string, string>;
    expect(h["Scalar-Event"]).toBe("meeting.booked");
    expect(h["Scalar-Delivery"]).toBe("d1");
    expect(verifySignature("whsec_live", init.body as string, h["Scalar-Signature"])).toBe(true);
    expect(db.update.mock.calls[0][0].data).toMatchObject({ attempts: 1, nextAttemptAt: null, lastStatus: 200 });
    expect(db.update.mock.calls[0][0].data.deliveredAt).toBeInstanceOf(Date);
  });

  it("schedules a retry on failure and gives up after the last one", async () => {
    db.findMany.mockResolvedValue([row(0)]);
    const fail = vi.fn(async () => new Response("no", { status: 500 }));
    await deliverDueWebhooks({ now, fetcher: fail as unknown as typeof fetch });
    expect(db.update.mock.calls[0][0].data).toMatchObject({ attempts: 1, lastStatus: 500 });
    expect(db.update.mock.calls[0][0].data.nextAttemptAt).toBeInstanceOf(Date);

    db.update.mockClear();
    db.findMany.mockResolvedValue([row(7)]);
    await deliverDueWebhooks({ now, fetcher: fail as unknown as typeof fetch });
    expect(db.update.mock.calls[0][0].data).toMatchObject({ attempts: 8, nextAttemptAt: null });
  });

  it("skips a row another run already claimed", async () => {
    db.findMany.mockResolvedValue([row(0)]);
    db.updateMany.mockResolvedValue({ count: 0 });
    const fetcher = vi.fn();
    await deliverDueWebhooks({ now, fetcher: fetcher as unknown as typeof fetch });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
