"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { LiveNumber } from "@/components/number-flow/LiveNumber";
import { ArrowRight } from "@/components/jiggicons";

/**
 * An interactive usage estimator for the pricing page. Drag the sliders for the
 * work your agents do in a month and it sums the credits live (1 credit = $0.01)
 * and recommends the plan that covers it. Honest math: each driver uses the same
 * credit cost the product charges.
 */

type Driver = {
  id: string;
  label: string;
  unit: string;
  cost: number; // credits per unit
  max: number;
  step: number;
  default: number;
};

const drivers: Driver[] = [
  { id: "discovery", label: "Discovery runs", unit: "prompts", cost: 12, max: 200, step: 5, default: 40 },
  { id: "emails", label: "Verified emails", unit: "found", cost: 8, max: 600, step: 10, default: 120 },
  { id: "enrich", label: "Company enrichments", unit: "companies", cost: 30, max: 300, step: 5, default: 60 },
  { id: "research", label: "Deep research runs", unit: "reports", cost: 18, max: 200, step: 5, default: 20 },
];

// Plan monthly credit allotments, smallest first. Business is omitted here: it
// carries fewer credits than Pro (it trades credit volume for more monitors).
const plans = [
  { name: "Free", credits: 200, href: "/sign-up" },
  { name: "Starter", credits: 3000, href: "/sign-up?plan=starter" },
  { name: "Business", credits: 8000, href: "/sign-up?plan=business" },
  { name: "Pro", credits: 12000, href: "/sign-up?plan=pro" },
];

export function UsageEstimator() {
  const [vals, setVals] = useState<Record<string, number>>(
    Object.fromEntries(drivers.map((d) => [d.id, d.default])),
  );

  const total = useMemo(
    () => drivers.reduce((sum, d) => sum + vals[d.id] * d.cost, 0),
    [vals],
  );

  const recommended = useMemo(() => {
    const fit = plans.find((p) => p.credits >= total);
    if (fit) return { name: fit.name, href: fit.href, note: "covers this every month" };
    return { name: "Pro plus top-ups", href: "/sign-up?plan=pro", note: "or Business for a team" };
  }, [total]);

  const dollars = Math.round(total * 0.01);

  return (
    <div className="mx-auto grid max-w-4xl gap-4 rounded-[12px] border border-border bg-background p-6 sm:p-8 lg:grid-cols-[1fr_minmax(0,260px)]">
      {/* Sliders */}
      <div className="space-y-6">
        {drivers.map((d) => (
          <div key={d.id}>
            <div className="flex items-baseline justify-between">
              <label htmlFor={`est-${d.id}`} className="text-sm font-medium text-foreground">
                {d.label}
              </label>
              <span className="text-sm font-medium tabular-nums text-foreground">
                <LiveNumber value={vals[d.id]} locales="en-US" />{" "}
                <span className="text-xs font-normal text-muted-foreground">{d.unit} / mo</span>
              </span>
            </div>
            <input
              id={`est-${d.id}`}
              type="range"
              min={0}
              max={d.max}
              step={d.step}
              value={vals[d.id]}
              onChange={(e) => setVals((v) => ({ ...v, [d.id]: Number(e.target.value) }))}
              className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary"
              aria-label={d.label}
            />
            <p className="mt-1 text-[11px] text-muted-foreground">{d.cost} credits each</p>
          </div>
        ))}
      </div>

      {/* Live total + recommendation */}
      <div className="flex flex-col justify-center rounded-[8px] border border-border bg-surface p-6 text-center">
        <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">Estimated</p>
        <p className="mt-2 font-semibold tracking-tight text-4xl tabular-nums text-foreground">
          <LiveNumber value={total} locales="en-US" />
        </p>
        <p className="text-sm text-muted-foreground">credits / month</p>
        <p className="mt-1 text-xs text-muted-foreground">about <LiveNumber value={dollars} locales="en-US" format={{ style: "currency", currency: "USD", maximumFractionDigits: 0 }} /> in usage</p>

        <div className="mt-5 border-t border-border pt-5">
          <p className="text-sm text-foreground">
            <span className="font-medium text-primary">{recommended.name}</span> {recommended.note}
          </p>
          <Link
            href={recommended.href}
            className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-[4px] bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Get started
            <ArrowRight className="size-4" />
          </Link>
        </div>
      </div>
    </div>
  );
}
