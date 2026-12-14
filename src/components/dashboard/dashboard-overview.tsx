"use client";

import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import { AsciiField } from "@/components/dashboard/ascii-field";
import { Button } from "@/components/ui/button";
import { GlobalSearch } from "@/components/dashboard/global-search";
import { CommandBox } from "@/components/dashboard/command-box";
import { PulseMoment } from "@/components/dashboard/pulse-moment";
import { NeedsYou, type NeedsData } from "@/components/dashboard/needs-you";
import { BreakupQueue, type PendingDraftItem } from "@/components/dashboard/breakup-queue";
import { cn } from "@/lib/utils";
import type { PulseData } from "@/lib/pulse";

// ─── Motion helpers ──────────────────────────────────────────────────────────

const containerVariants = {
  hidden: {},
  show: {
    transition: {
      staggerChildren: 0.04,
    },
  },
};

const cardVariants = {
  hidden: { opacity: 0, y: 4 },
  show: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.2,
      ease: "easeOut" as const,
    },
  },
};

function BentoCard({
  children,
  className,
  href,
  hoverLift = true,
}: {
  children: React.ReactNode;
  className?: string;
  href?: string;
  hoverLift?: boolean;
}) {
  const inner = (
    <motion.div
      variants={cardVariants}
      className={cn(
        "relative overflow-hidden rounded-[8px] border border-border bg-background",
        hoverLift && "transition-colors duration-100 hover:border-border-strong",
        className,
      )}
    >
      {children}
    </motion.div>
  );

  if (href) {
    return (
      <Link href={href} className="group block h-full">
        {inner}
      </Link>
    );
  }
  return inner;
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface DashboardOverviewProps {
  firstName?: string | null;
  pulse?: PulseData | null;
  /** No records yet: render a designed "begin" state, never a wall of zeros. */
  isEmpty?: boolean;
  /** The everyday worklist counts ("what needs me now"). */
  needs?: NeedsData;
  /** Pending breakup drafts awaiting human review, oldest first. Empty/omitted
   *  renders nothing - the card only appears when there's a real decision to make. */
  breakupDrafts?: PendingDraftItem[];
}

// ─── Dashboard ────────────────────────────────────────────────────────────────

export function DashboardOverview({
  firstName,
  pulse = null,
  isEmpty = false,
  needs = { replied: 0, dueFollowup: 0, toEnrich: 0, radarSignals: 0 },
  breakupDrafts = [],
}: DashboardOverviewProps) {
  const reduce = useReducedMotion();

  const greeting = isEmpty
    ? firstName
      ? `Welcome, ${firstName}.`
      : "Welcome."
    : firstName
      ? `Good to see you, ${firstName}.`
      : "Good to see you.";

  return (
    <motion.div
      variants={containerVariants}
      initial={reduce ? "show" : "hidden"}
      animate="show"
      className="space-y-3"
    >
      {/* ── The Pulse: what the agent did while you were away. First thing a
          returning user sees; only rendered when there's a real delta. ── */}
      {pulse && (
        <motion.div variants={cardVariants}>
          <PulseMoment pulse={pulse} />
        </motion.div>
      )}

      {/* ── HERO card (tall, full width) ─────────────────────────────────── */}
      {/* The hero clips only its decorative layers, so the search results
          can open past its bottom edge instead of being cut off. */}
      <BentoCard hoverLift={false} className="relative z-20 min-h-70 overflow-visible lg:min-h-75">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
          {/* ASCII field - reduced opacity on light mode to preserve text contrast */}
          <AsciiField
            className="absolute inset-0 size-full opacity-[0.18] dark:opacity-[0.30]"
            cell={13}
          />

          {/* Blue radial accent - bottom-right */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "radial-gradient(ellipse 70% 60% at 90% 110%, rgba(90,176,232,0.18) 0%, transparent 65%)",
            }}
          />

          {/* Top-left soft blue smear */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -left-20 -top-20 size-72 rounded-full opacity-20"
            style={{
              background:
                "radial-gradient(circle, rgba(90,176,232,0.35) 0%, transparent 70%)",
              filter: "blur(40px)",
            }}
          />

          {/* Bottom hairline */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-px"
            style={{
              background:
                "linear-gradient(90deg, transparent, rgba(90,176,232,0.5) 50%, transparent)",
            }}
          />

          {/* Subtle scrim behind the greeting text - boosts contrast on light mode */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 dark:hidden"
            style={{
              background:
                "radial-gradient(ellipse 80% 70% at 20% 60%, rgba(255,255,255,0.55) 0%, transparent 70%)",
            }}
          />
        </div>

        <div className="relative z-10 flex h-full flex-col justify-between p-4 sm:p-6">
          {/* Eyebrow */}
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-primary">
            SCALAR // RESEARCH
          </p>

          {/* Main content */}
          <div className="mt-5 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <motion.div
              variants={{
                hidden: {},
                show: { transition: { staggerChildren: 0.04, delayChildren: 0.05 } },
              }}
            >
              <motion.h1
                variants={cardVariants}
                className="text-2xl font-semibold leading-tight text-foreground sm:text-3xl"
              >
                {greeting}
              </motion.h1>
              {isEmpty && (
                <motion.p
                  variants={cardVariants}
                  className="mt-1 max-w-md text-sm text-fg-secondary"
                >
                  Nothing here yet, and that&apos;s the point. Tell Scalar who you sell to and watch your CRM build itself.
                </motion.p>
              )}

              {/* The one command box - the front door. Type what you want and
                  Scalar routes + runs it. Global search (find what you already
                  have) sits below it as the quieter, secondary affordance. */}
              <motion.div variants={cardVariants} className="mt-4 max-w-xl">
                <CommandBox />
              </motion.div>
              <motion.div variants={cardVariants} className="mt-2 max-w-md">
                <GlobalSearch />
              </motion.div>

              {isEmpty && (
                <motion.div variants={cardVariants} className="mt-5">
                  <span className="text-base font-medium leading-snug text-foreground">
                    One sentence in the box above,
                    <br className="hidden sm:block" /> and it starts filling.
                  </span>
                </motion.div>
              )}
            </motion.div>

            {/* CTA */}
            <div className="flex shrink-0 flex-col gap-2 sm:flex-row lg:flex-col lg:items-end">
              {isEmpty ? (
                <>
                  <Button asChild>
                    <Link href="/welcome">Build my CRM</Link>
                  </Button>
                  <Button variant="outline" asChild>
                    <Link href="/integrations">Connect your agent</Link>
                  </Button>
                </>
              ) : (
                <>
                  <Button asChild>
                    <Link href="/discover">Discover contacts</Link>
                  </Button>
                  <Button variant="outline" asChild>
                    <Link href="/agent">Ask Scalar</Link>
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </BentoCard>

      {/* ── Needs you: the everyday worklist, once there is something to work. ── */}
      {!isEmpty && (
        <motion.div variants={cardVariants}>
          <NeedsYou needs={needs} />
        </motion.div>
      )}

      {/* ── Breakup drafts: stalled deals Scalar drafted a close-out for.
          Renders nothing when the queue is empty - never a dead card. ── */}
      {breakupDrafts.length > 0 && (
        <motion.div variants={cardVariants}>
          <BreakupQueue initialDrafts={breakupDrafts} />
        </motion.div>
      )}
    </motion.div>
  );
}
