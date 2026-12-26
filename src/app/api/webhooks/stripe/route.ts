import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { closeFunding } from "@/lib/wallet/fund";
import { account,localOnly } from "@/lib/wallet/authority";
import { PLANS, refillToAllotment,checkoutAllotment } from "@/lib/credits";
import { planForPriceId, verifyStripeSignature } from "@/lib/stripe";
import { maybeCleanupIdempotency } from "@/lib/maintenance";

// Stripe billing webhook. Verifies the Stripe-Signature header against
// STRIPE_WEBHOOK_SECRET, then applies plan changes:
//   - checkout.session.completed   -> upgrade the user, refill credits, store
//                                      the Stripe customer id
//   - invoice.paid (cycle renewal) -> refill the meter for the current plan
//   - customer.subscription.updated-> mid-cycle plan switch (portal/proration)
//   - customer.subscription.deleted-> drop back to free
// /api/webhooks(.*) is public in src/proxy.ts; the signature is the auth.

type StripeObject = Record<string, unknown>;

function customerIdOf(obj: StripeObject): string | undefined {
  const c = obj.customer;
  return typeof c === "string" ? c : undefined;
}

// The Price id on a subscription's first line item, used to tell which plan a
// subscription currently sits on after an update.
function currentPriceId(obj: StripeObject): string | undefined {
  const items = obj.items as { data?: Array<{ price?: { id?: string } }> } | undefined;
  const id = items?.data?.[0]?.price?.id;
  return typeof id === "string" ? id : undefined;
}

function metaOf(obj: StripeObject): { userId?: string; plan?: string;fundingId?:string } {
  const m = obj.metadata;
  return m && typeof m === "object" ? (m as { userId?: string; plan?: string;fundingId?:string }) : {};
}

export async function POST(req: Request) {
  try {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) {
      console.error("STRIPE_WEBHOOK_SECRET is not set");
      return NextResponse.json({ error: "Server misconfiguration" }, { status: 500 });
    }

    const rawBody = await req.text();
    const signature = req.headers.get("stripe-signature");
    if (!verifyStripeSignature(rawBody, signature, secret)) {
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }

    let event: { id?: string; type?: string; data?: { object?: StripeObject } };
    try {
      event = JSON.parse(rawBody) as typeof event;
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const type = event.type ?? "";
    const obj = event.data?.object ?? {};

    // Idempotency: Stripe delivers at-least-once and retries on any non-2xx.
    // CRITICAL ordering: we mark the event processed only AFTER the mutation
    // commits, never before. Marking first would, on a transient DB error
    // mid-grant, ack the subsequent retry as a duplicate and lose the paid
    // grant forever. The pre-check below skips events already fully applied;
    // the mutations themselves are all idempotent (GREATEST refills, plan set,
    // min-clamp), so a rare re-run after a mark-failure is harmless.
    if (event.id) {
      const seen = await prisma.processedEvent.findUnique({
        where: { id: event.id },
        select: { id: true },
      });
      if (seen) return NextResponse.json({ received: true, duplicate: true });
    }

    // Apply the effect. Throwing here returns 500 and Stripe retries, which is
    // safe precisely because the event was NOT yet marked processed.
    await applyStripeEvent(type, obj, event.id);

    // Mark processed now that the mutation has committed. Best-effort: if this
    // insert loses a race with a concurrent duplicate it throws P2002, which we
    // ignore (the mutation already ran, idempotently).
    if (event.id) {
      await prisma.processedEvent.create({ data: { id: event.id } }).catch(() => {});
      // Opportunistic bounded cleanup so the idempotency tables never grow
      // unbounded. Sampled + capped + fire-and-forget; never blocks the handler.
      maybeCleanupIdempotency(event.id);
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("Stripe event pending",error instanceof Error?error.name:"unknown");
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}

// Apply the side effect of a verified Stripe event. Every branch is idempotent
// (plan set + min-clamp are naturally so; refills are gated exactly-once on the
// event id), so a retry re-runs safely and the caller can defer marking the
// event processed until after this returns.
async function applyStripeEvent(type: string, obj: StripeObject, eventId?: string): Promise<void> {
  // Initial purchase: a Checkout completed in subscription mode.
  if(type==="checkout.session.expired"||type==="checkout.session.async_payment_failed"){
    const {userId,fundingId}=metaOf(obj);
    if(userId&&fundingId)await closeFunding(userId,fundingId,"stripe");
    return;
  }
  if (type === "checkout.session.completed"||type==="checkout.session.async_payment_succeeded") {
    if(type==="checkout.session.completed"&&obj.payment_status==="unpaid")return;
    const { userId, plan } = metaOf(obj);
    if (!userId || !plan || !Object.hasOwn(PLANS,plan)) {
      console.warn("[stripe] checkout.session.completed missing userId/plan metadata");
      return;
    }
    const customerId = customerIdOf(obj);
    await checkoutAllotment(userId,plan,eventId,customerId);
    const fundingId=metaOf(obj).fundingId;
    if(fundingId)await closeFunding(userId,fundingId,"stripe");
    return;
  }

  // Recurring renewal: refill the meter for the user's current plan. The first
  // invoice (subscription_create) is already handled by the checkout event, so
  // only refill on later cycles to avoid double-granting.
  if (type === "invoice.paid") {
    const customerId = customerIdOf(obj);
    if (obj.billing_reason === "subscription_cycle" && customerId) {
      const user = await prisma.user.findFirst({
        where: { stripeCustomerId: customerId },
        select: { id: true, plan: true },
      });
      if (user) {
        // Refill the plan allotment but keep any mid-cycle top-ups (GREATEST),
        // so a renewal never destroys credits the user paid extra for.
        await refillToAllotment(user.id, user.plan, eventId);
      }
    }
    return;
  }

  // Mid-cycle plan switch (e.g. an upgrade/downgrade through Stripe's customer
  // portal). Only act when the plan actually changed, so unrelated updates
  // (cancel_at_period_end toggles, payment-method or card changes) never refill
  // the meter. The proration invoice carries billing_reason "subscription_update",
  // which the invoice.paid handler ignores, so credit is granted here once.
  if (type === "customer.subscription.updated") {
    const status = typeof obj.status === "string" ? obj.status : "";
    if (status !== "active" && status !== "trialing") return;
    const newPlan = planForPriceId(currentPriceId(obj));
    if (!newPlan) return;

    const { userId } = metaOf(obj);
    const customerId = customerIdOf(obj);
    const resolvedId =
      userId ??
      (customerId
        ? (
            await prisma.user.findFirst({
              where: { stripeCustomerId: customerId },
              select: { id: true },
            })
          )?.id
        : undefined);
    if (!resolvedId) {
      console.warn("[stripe] subscription.updated with no resolvable user");
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: resolvedId },
      select: { plan: true },
    });
    if (user && user.plan !== newPlan) {
      // Set new plan; refill uses GREATEST so mid-cycle top-ups are preserved.
      await checkoutAllotment(resolvedId,newPlan,eventId,customerId);
    }
    return;
  }

  // Subscription ended (canceled, or churned after dunning): drop to free.
  if (type === "customer.subscription.deleted") {
    const { userId } = metaOf(obj);
    const customerId = customerIdOf(obj);
    const resolvedId =
      userId ??
      (customerId
        ? (
            await prisma.user.findFirst({
              where: { stripeCustomerId: customerId },
              select: { id: true },
            })
          )?.id
        : undefined);
    if (!resolvedId) {
      console.warn("[stripe] subscription.deleted with no resolvable user");
      return;
    }
    await prisma.$transaction(async tx=>{
      const u=await account(tx,resolvedId);
      if(u.walletState!=="local")throw localOnly();
      // Preserve purchased funds and any existing holds on plan cancellation.
      await tx.user.update({where:{id:resolvedId},data:{plan:"free"}});
    });
  }
}
