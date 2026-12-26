import { NextRequest, NextResponse } from "next/server";
import { OpError } from "@/lib/op-error";
import { beginFunding,closeFunding,noPlans } from "@/lib/wallet/fund";
import { getWorkspaceAdmin } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { createCheckoutSession, priceIdFor, stripeConfigured } from "@/lib/stripe";
import type { PaidPlanName } from "@/lib/credits";

const PAID_PLANS = ["starter", "pro", "business", "team"] as const;

// POST /api/billing/checkout  body: { plan: "starter" | "pro" | "business" }
// Creates a Stripe Checkout session and returns its URL. Env-gated: without
// STRIPE_SECRET_KEY (or the plan's price id) this returns 501 so the UI can
// show "Billing launches soon".
export async function POST(req: NextRequest) {
  try {
    const ctx = await getWorkspaceAdmin();
    const user = ctx.account;

    const rate = await checkRateLimit(`billing-checkout:${user.id}`, 10, 60_000);
    if (!rate.success) {
      return refusal(rate, { message: "Too many requests" });
    }

    const body = (await req.json().catch(() => null)) as { plan?: string } | null;
    const plan = body?.plan;
    if (!plan || !(PAID_PLANS as readonly string[]).includes(plan)) {
      return NextResponse.json(
        { error: "plan must be starter, pro, business, or team" },
        { status: 400 },
      );
    }

    // The team plan is bought FOR a workspace, from team context, by an admin.
    if (plan === "team") {
      if (user.accountType !== "workspace") {
        return NextResponse.json(
          { error: "Switch to your team workspace to buy the team plan." },
          { status: 400 },
        );
      }
    }

    if(user.walletState!=="local")throw noPlans();
    if (!stripeConfigured()) {
      return NextResponse.json({ error: "Billing is not configured yet." }, { status: 501 });
    }

    const priceId = priceIdFor(plan as PaidPlanName);
    if (!priceId) {
      return NextResponse.json(
        { error: `Billing is not configured for the ${plan} plan yet.` },
        { status: 501 },
      );
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://tryscalar.xyz";
    const pending=await beginFunding(user.id,"stripe");
    const result = await createCheckoutSession({
      fundingId:pending.id,
      priceId,
      userId: user.id,
      plan,
      successUrl: `${appUrl}/dashboard?upgraded=1`,
      cancelUrl: `${appUrl}/dashboard?checkout=cancelled`,
    });

    if ("error" in result) {
      if(result.declined)await closeFunding(user.id,pending.id,"stripe");
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ url: result.url });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if(e instanceof OpError)return NextResponse.json({error:e.message},{status:e.status});
    console.error("Checkout could not be confirmed");
    return NextResponse.json({ error: "Checkout failed" }, { status: 500 });
  }
}
