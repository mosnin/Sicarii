"use client";

import Link from "next/link";
import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { ArrowRight, Checkmark } from "@/components/jiggicons";
import { motion } from "motion/react";
import { cn } from "@/lib/utils";
import { UsageEstimator } from "@/components/marketing/usage-estimator";
import Border2 from "@/components/pixel-perfect/border2";
import {
  IllustrationFrame,
  ThreeStepsLive,
} from "@/components/marketing/illustrations";

// Launch sale: list price is 2x the live price, struck through. Set SALE=false
// to end it (prices then show at their live value with no strike-through).
const SALE = true;

type Plan = {
  name: string;
  price: number; // live monthly price (USD)
  credits: string;
  blurb: string;
  features: string[];
  cta: string;
  href: string;
  popular?: boolean;
};

const plans: Plan[] = [
  {
    name: "Free",
    price: 0,
    credits: "200 credits / mo",
    blurb: "Kick the tires. Feel your CRM fill itself, once.",
    features: [
      "1 seat",
      "Full MCP + the built-in agent",
      "All discovery & enrichment tools",
      "Community support",
    ],
    cta: "Start free",
    href: "/sign-up",
  },
  {
    name: "Starter",
    price: 39,
    credits: "3,000 credits / mo",
    blurb: "For one operator running an agent.",
    features: [
      "1 seat",
      "Full MCP + agent (read & write)",
      "All enrichment, discovery & deep research",
      "1 scheduled monitor",
      "Top-up credits at $0.012 each",
      "Email support",
    ],
    cta: "Get Starter",
    href: "/sign-up?plan=starter",
  },
  {
    name: "Pro",
    price: 129,
    credits: "12,000 credits / mo",
    blurb: "For power users compounding a real pipeline.",
    features: [
      "1 seat",
      "Everything in Starter",
      "10 scheduled monitors",
      "Multiple API keys for your agents",
      "Priority support",
    ],
    cta: "Get Pro",
    href: "/sign-up?plan=pro",
    popular: true,
  },
  {
    name: "Business",
    price: 99,
    credits: "8,000 credits / mo",
    blurb: "For running a wall of monitors on autopilot.",
    features: [
      "1 seat",
      "Everything in Pro",
      "25 scheduled monitors",
      "Priority support",
    ],
    cta: "Get Business",
    href: "/sign-up?plan=business",
  },
];

// What a credit buys. Credits are denominated in cents (1 credit = $0.01) and
// every action is priced at roughly 3x its underlying provider cost, so usage
// is always margin-positive. CRM reads/writes are free.
const creditCosts: { action: string; credits: string }[] = [
  { action: "Agent turn / CRM read & write", credits: "1" },
  { action: "Web search", credits: "2" },
  { action: "Find a contact's LinkedIn", credits: "3" },
  { action: "Find a verified work email", credits: "8" },
  { action: "Find a verified phone", credits: "12" },
  { action: "Discover companies from a prompt", credits: "12" },
  { action: "Deep report / analyze a site", credits: "8" },
  { action: "Enrich a company aspect", credits: "30" },
  { action: "Scheduled deep research run", credits: "18" },
];

function PriceTag({ plan }: { plan: Plan }) {
  if (plan.price === 0) {
    return <span className="font-semibold tracking-tight text-5xl text-foreground">$0</span>;
  }
  const list = plan.price * 2;
  return (
    <div className="flex flex-col items-center">
      {SALE && (
        <span className="text-sm text-muted-foreground line-through">${list}</span>
      )}
      <div className="flex items-baseline gap-1">
        <span className="font-semibold tracking-tight text-5xl text-foreground">${plan.price}</span>
        <span className="text-sm text-muted-foreground">/mo</span>
      </div>
    </div>
  );
}

export default function PricingPage() {
  return (
    <>
      <Header />
      <main className="flex-1 pt-16">
        {/* Hero */}
        <section className="relative overflow-hidden py-24 sm:py-28">
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom,rgba(90,176,232,0.25),transparent_70%)]" />
          <div className="relative z-10 mx-auto max-w-3xl px-4 text-center">
            {SALE && (
              <Badge variant="primary" className="mb-4">Launch sale: 50% off</Badge>
            )}
            <h1 className="font-medium tracking-tight text-5xl text-foreground sm:text-6xl lg:text-7xl">
              Choose a plan for <span className="text-primary">your pipeline.</span>
            </h1>
            <p className="mx-auto mt-5 max-w-xl text-lg text-muted-foreground">
              Each plan includes usage credits. Estimate how much you need for discovery, enrichment and agent runs below.
            </p>
          </div>
        </section>

        <IllustrationFrame
          claim="You are four steps from a CRM that fills itself."
          detail="No import, no schema to design, no onboarding call. Connect your agent, say who you sell to, and the records start landing."
        >
          <ThreeStepsLive />
        </IllustrationFrame>

        {/* Plan cards */}
        <section className="-mt-8 pb-8">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {plans.map((plan, index) => (
                <motion.div
                  key={plan.name}
                  initial={{ opacity: 0, y: 8 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.25, delay: index * 0.08 }}
                >
                  <Card
                    className={cn(
                      "relative flex h-full flex-col rounded-[8px] border-border",
                      plan.popular && "border-primary",
                    )}
                  >
                    {plan.popular && (
                      <>
                        <Border2 className="opacity-80" />
                        <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                          <Badge variant="default" className="bg-primary text-primary-foreground">Most popular</Badge>
                        </div>
                      </>
                    )}
                    <CardHeader className="text-center">
                      <CardTitle className="text-xl font-semibold">{plan.name}</CardTitle>
                      <div className="mt-4">
                        <PriceTag plan={plan} />
                      </div>
                      <p className="mt-3 text-sm font-semibold text-primary">{plan.credits}</p>
                      <CardDescription className="mt-2">{plan.blurb}</CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-1 flex-col">
                      <ul className="flex-1 space-y-3">
                        {plan.features.map((f) => (
                          <li key={f} className="flex items-start gap-2.5 text-sm">
                            <Checkmark animate="none" className="mt-0.5 size-4 shrink-0 text-primary" />
                            <span>{f}</span>
                          </li>
                        ))}
                      </ul>
                      <Button
                        variant={plan.popular ? "default" : "outline"}
                        className="mt-8 w-full"
                        asChild
                      >
                        <Link href={plan.href}>
                          {plan.cta}
                          <ArrowRight className="ml-1 size-4" />
                        </Link>
                      </Button>
                    </CardContent>
                  </Card>
                </motion.div>
              ))}
            </div>

            {/* Enterprise strip */}
            <div className="mt-6 rounded-[8px] border border-border bg-background p-6 text-center sm:flex sm:items-center sm:justify-between sm:text-left">
              <div>
                <p className="text-lg font-semibold text-foreground">Enterprise</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Bring your own provider keys (cost pass-through, cheaper
                  credits), volume pricing, SSO, and an SLA.
                </p>
              </div>
              <Button variant="outline" className="mt-4 sm:mt-0" asChild>
                <Link href="/contact">Talk to us <ArrowRight className="ml-1 size-4" /></Link>
              </Button>
            </div>
          </div>
        </section>

        {/* How credits work */}
        <section className="py-16 sm:py-20">
          <div className="mx-auto max-w-2xl px-4 sm:px-6 lg:px-8">
            <div className="text-center">
              <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">How credits work</p>
              <h2 className="font-semibold tracking-tight mt-3 text-3xl text-foreground sm:text-4xl">
                You only pay for the <span className="text-primary">heavy lifting</span>
              </h2>
              <p className="mt-4 text-muted-foreground">
                1 credit = $0.01. Reading and writing your CRM is free; you spend
                credits only when an agent pulls real data from the outside world.
              </p>
            </div>
            <div className="mt-10 overflow-hidden rounded-[8px] border border-border bg-background">
              {creditCosts.map((row, i) => (
                <div
                  key={row.action}
                  className={cn(
                    "flex h-10 items-center justify-between px-4 text-sm",
                    i !== 0 && "border-t border-border",
                  )}
                >
                  <span className="text-foreground">{row.action}</span>
                  <span className="font-medium tabular-nums text-primary">
                    {row.credits} {row.credits === "1" ? "credit" : "credits"}
                  </span>
                </div>
              ))}
            </div>
            <p className="mt-4 text-center text-xs text-muted-foreground">
              Monthly credits reset with your plan. You can top up anytime.
              A missed Scalar credit lookup costs no credits. Admetos Research
              lists a separate USD limit for Treg. A provider charge can apply
              even when no match is saved.
            </p>
          </div>
        </section>

        {/* Interactive usage estimator */}
        <section className="pb-24 sm:pb-28">
          <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-2xl text-center">
              <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">Estimate</p>
              <h2 className="font-semibold tracking-tight mt-3 text-3xl text-foreground sm:text-4xl">
                Size it to <span className="text-primary">your month</span>
              </h2>
              <p className="mt-4 text-muted-foreground">
                Drag the sliders for the work your agents do. We will add up the
                credits and point you at the plan that fits.
              </p>
            </div>
            <div className="mt-12">
              <UsageEstimator />
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
