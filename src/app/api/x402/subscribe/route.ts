import { NextRequest, NextResponse } from "next/server";
import { OpError } from "@/lib/op-error";
import { beginFunding,closeFunding,noPlans } from "@/lib/wallet/fund";
import { resolveRequestUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { applyPlan, alreadyCredited, PLAN_USD, PLANS, type PaidPlanName } from "@/lib/credits";
import {
  buildRequirements,
  grantAfterSettle,
  isX402Configured,
  paymentRef,
  paymentRequiredBody,
  readPayment,
  settlePayment,
  verifyPayment,
  x402Network,
} from "@/lib/x402";

// Buy a plan over x402. A connected agent pays the monthly price in USDC and the
// account is set to that plan with a fresh 30-day window. USDC is not recurring,
// so this is a 30-day pass the agent re-pays; humans paying by card still go
// through Stripe (/api/billing/checkout). Same 402 -> pay -> retry dance as the
// top-up route.

const PAID_PLANS = Object.keys(PLAN_USD) as PaidPlanName[];

export async function GET(req: NextRequest) {
  const user = await resolveRequestUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if(user.walletState!=="local")return NextResponse.json({
    wallet:user.walletState==="shared"?"admetos":"frozen",
    available:false,
    plans:[]
  },{headers:{"Cache-Control":"no-store"}});
  return NextResponse.json({
    protocol: "x402",
    configured: isX402Configured(),
    network: x402Network(),
    plans: PAID_PLANS.map((plan) => ({
      plan,
      usd: PLAN_USD[plan],
      credits: PLANS[plan].credits,
      period: "30 days",
    })),
    usage:
      "POST here with an x402 payment client and { plan }. The first call returns 402 with payment requirements; pay and retry to activate the plan.",
  });
}

export async function POST(req: NextRequest) {
  try {
    const user = await resolveRequestUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const rate = await checkRateLimit(`x402-subscribe:${user.id}`, 20, 60_000);
    if (!rate.success) {
      return refusal(rate);
    }

    if(user.walletState==="frozen")return NextResponse.json({error:"A wallet transfer is in progress."},{status:409});
    if(user.walletState!=="local")throw noPlans();
    if (user.walletState==="local"&&!isX402Configured()) {
      return NextResponse.json(
        { error: "Agent payments are not configured yet." },
        { status: 501 },
      );
    }

    const body = (await req.json().catch(() => ({}))) as { plan?: string };
    const plan = body.plan as PaidPlanName | undefined;
    if (!plan || !PAID_PLANS.includes(plan)) {
      return NextResponse.json(
        { error: `plan must be one of: ${PAID_PLANS.join(", ")}` },
        { status: 400 },
      );
    }

    const priceUsd = PLAN_USD[plan];
    const resource = new URL(req.url).origin + "/api/x402/subscribe";
    const requirements = buildRequirements({
      priceUsd,
      resource,
      description: `Scalar ${plan} plan, 30 days`,
    });

    const payload = readPayment(req);
    if (!payload) {
      return NextResponse.json(paymentRequiredBody(requirements), { status: 402 });
    }

    const verified = await verifyPayment(payload, requirements);
    if (!verified.ok) {
      return NextResponse.json(
        paymentRequiredBody(requirements, `Payment invalid: ${verified.reason}`),
        { status: 402 },
      );
    }

    // Idempotency: if this payment already applied, return success without
    // settling again (a benign client retry, never a second charge). Reject
    // payloads with no nonce - they can't be idempotency-keyed safely.
    const ref = paymentRef(payload);
    if (!ref) {
      return NextResponse.json(
        paymentRequiredBody(requirements, "Payment payload missing nonce."),
        { status: 402 },
      );
    }
    const prior = await alreadyCredited(user.id, ref);
    if (prior !== null) {
      return NextResponse.json({ plan, duplicate: true });
    }

    const funding=await beginFunding(user.id,"x402",ref);
    const settled = await settlePayment(payload, requirements);
    if (!settled.ok) {
      await closeFunding(user.id,funding.id,"x402");
      return NextResponse.json(
        paymentRequiredBody(requirements, `Settlement failed: ${settled.reason}`),
        { status: 402 },
      );
    }

    // applyPlan is idempotent on ref; grantAfterSettle retries + reconciliation-
    // logs so a post-settle failure can never silently lose the paid plan.
    await grantAfterSettle(
      () => applyPlan(user.id, plan, { ref }),
      { transaction: settled.transaction, userId: user.id, ref, amount: `plan:${plan}` },
    );
    await closeFunding(user.id,funding.id,"x402");
    return NextResponse.json(
      {
        plan,
        credits: PLANS[plan].credits,
        period: "30 days",
        network: x402Network(),
        transaction: settled.transaction,
      },
      { headers: { "X-PAYMENT-RESPONSE": settled.responseHeader } },
    );
  } catch (e) {
    if(e instanceof OpError)return NextResponse.json({error:e.message},{status:e.status});
    console.error("Payment status unavailable");
    return NextResponse.json({ error: "Subscription failed" }, { status: 500 });
  }
}
