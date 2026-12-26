import { createHmac, randomUUID } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST } from "@/app/api/webhooks/stripe/route";
import { createCheckoutSession, planForPriceId } from "@/lib/stripe";
import { beginFunding } from "@/lib/wallet/fund";
import { getBilling, PLANS, withCredits } from "@/lib/credits";
import { prisma } from "@/lib/prisma";

const secret = "checkout-fixture";
const id = () => randomUUID();
const customer = () => "cus_" + id();
const eventId = () => "evt_" + id();

describe("Stripe checkout request", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("pins the funding ID to Stripe request and webhook metadata", async () => {
    const fundingId = id();
    const userId = id();
    const request = vi.fn(async (output: RequestInfo | URL, init?: RequestInit) => {
      expect(output).toBe("https://api.stripe.com/v1/checkout/sessions");
      expect(new Headers(init?.headers).get("Idempotency-Key")).toBe("scalar." + fundingId);
      const meta = new URLSearchParams(String(init?.body));
      expect(meta.get("metadata[fundingId]")).toBe(fundingId);
      expect(meta.get("metadata[userId]")).toBe(userId);
      expect(meta.get("subscription_data[metadata][userId]")).toBe(userId);
      return Response.json({ url: "https://checkout.stripe.com/fixture" });
    });
    vi.stubEnv("STRIPE_SECRET_KEY", "local-fixture");
    vi.stubGlobal("fetch", request);
    const input = {
      fundingId,
      userId,
      plan: "team",
      priceId: "price_fleet",
      successUrl: "https://scalar.test/ok",
      cancelUrl: "https://scalar.test/cancel",
    };
    expect(await createCheckoutSession(input)).toEqual({ url: "https://checkout.stripe.com/fixture" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const status of [400, 408, 409, 503]) {
      request.mockResolvedValueOnce(new Response(null, { status }));
      expect(await createCheckoutSession(input)).toMatchObject({ status: 502, declined: status === 400 });
    }
  });
  it("recognizes the team plan for a subscription change", () => {
    vi.stubEnv("STRIPE_PRICE_TEAM", "price_fleet");
    expect(planForPriceId("price_fleet")).toBe("team");
  });
});

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("billing webhooks against real PostgreSQL", () => {
  let userId: string;
  let customerId: string;
  const read = () => prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const pending = () => prisma.salesFunding.count({ where: { userId, closedAt: null } });
  const eventIds = new Set<string>();
  const apply = async (type: string, obj: Record<string, unknown>, event = eventId()) => {
    const body = JSON.stringify({ id: event, type, data: { object: { customer: customerId, ...obj } } });
    const t = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret)
      .update(t + "." + body)
      .digest("hex");
    eventIds.add(event);
    const request = new Request("https://scalar.test/api/webhooks/stripe", {
      method: "POST",
      body,
      headers: { "stripe-signature": `t=${t},v1=${signature}` },
    });
    return POST(request);
  };
  const checkout = async () => {
    const { id: fundingId } = await beginFunding(userId, "stripe");
    return {
      id: "cs_" + id(),
      metadata: { fundingId, userId, plan: "team" },
      mode: "subscription",
      payment_status: "paid",
    };
  };
  beforeEach(async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
    customerId = customer();
    userId = (
      await prisma.user.create({
        data: {
          clerkId: id(),
          email: id() + "@example.test",
          plan: "free",
          creditsRemaining: 141,
          creditsResetAt: new Date(Date.now() + 86400000),
        },
      })
    ).id;
  });
  afterEach(async () => {
    await prisma.processedEvent.deleteMany({ where: { id: { in: [...eventIds] } } });
    await prisma.user.delete({ where: { id: userId } });
    eventIds.clear();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  it("does not apply an unpaid checkout, handles completed payment and repeated delivery exactly once", async () => {
    const session = await checkout();
    expect((await apply("checkout.session.completed", { ...session, payment_status: "unpaid" })).status).toBe(
      200,
    );
    expect(await pending()).toBe(1);
    expect((await read()).creditsRemaining).toBe(141);
    const event = eventId();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => apply("checkout.session.async_payment_succeeded", session, event)),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await pending()).toBe(0);
    expect(await read()).toMatchObject({
      plan: "team",
      creditsRemaining: PLANS.team.credits,
      stripeCustomerId: customerId,
    });
    expect(await prisma.creditLedger.count({ where: { userId } })).toBe(1);
    await withCredits(userId, "web_search", async (pay) => {
      await pay();
    });
    await apply("checkout.session.async_payment_succeeded", session, event);
    expect((await getBilling(userId)).creditsRemaining).toBe(PLANS.team.credits - 2);
  });
  it.each(["checkout.session.expired", "checkout.session.async_payment_failed"])(
    "unblocks an abandoned checkout on %s",
    async (type) => {
      const session = await checkout();
      expect(await pending()).toBe(1);
      expect((await apply(type, { ...session, payment_status: "unpaid" })).status).toBe(200);
      expect(await pending()).toBe(0);
      expect((await read()).creditsRemaining).toBe(141);
    },
  );
  it("keeps working funds reserved through cancellation and keeps extra credits", async () => {
    await apply("checkout.session.completed", await checkout());
    await prisma.user.update({ where: { id: userId }, data: { creditsRemaining: 42000 } });
    await withCredits(userId, "web_search", async (pay) => {
      await apply("customer.subscription.deleted", { metadata: { userId } });
      expect(await read()).toMatchObject({ creditsRemaining: 42000, reservedCredits: 2, plan: "free" });
      await pay();
    });
    expect(await read()).toMatchObject({ creditsRemaining: 41998, reservedCredits: 0 });
  });
  it.each(["frozen", "shared"])(
    "refuses to acknowledge a late checkout on a %s workspace",
    async (walletState) => {
      const session = await checkout();
      await prisma.user.update({ where: { id: userId }, data: { walletState } });
      vi.spyOn(console, "error").mockImplementation(() => {});
      const event = eventId();
      const result = await apply("checkout.session.completed", session, event);
      expect(result.status).toBe(500);
      expect(await pending()).toBe(1);
      expect(await prisma.processedEvent.count({ where: { id: event } })).toBe(0);
      expect(await read()).toMatchObject({ creditsRemaining: 141, plan: "free" });
    },
  );
});
