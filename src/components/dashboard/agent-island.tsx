"use client";

/**
 * AgentIsland - the ambient status HUD, built on the DynamicIsland motion
 * surface (see DESIGN.md, Motion Surfaces). Sits at the right of the view
 * header like a hardware status island: collapsed it whispers the credit
 * meter; tapped, it springs open to the plan, meter, and live radar count.
 * Quiet leverage: the product state is always one glance away, never a page.
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  DynamicIsland,
  DynamicIslandProvider,
  DynamicContainer,
  useDynamicIslandSize,
} from "@/components/ui/dynamic-island";
import { LiveNumber } from "@/components/number-flow/LiveNumber";

function IslandBody({
  credits,
  plan,
  radarActive,
}: {
  credits: number;
  plan: string;
  radarActive: number;
}) {
  const { state, setSize } = useDynamicIslandSize();
  const [open, setOpen] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Auto-tuck after a glance; a HUD should never demand attention.
  useEffect(() => {
    if (open) {
      timerRef.current = setTimeout(() => {
        setSize("compact");
        setOpen(false);
      }, 8000);
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [open, setSize]);

  function toggle() {
    if (open) {
      setSize("compact");
      setOpen(false);
    } else {
      setSize("long");
      setOpen(true);
    }
  }

  return (
    // A div with button semantics rather than <button>: the expanded state
    // nests a Link, and an anchor inside a button is invalid HTML.
    <div
      role="button"
      tabIndex={0}
      onClick={toggle}
      onKeyDown={(e) => {
        if(e.currentTarget!==e.target)return;
        if(e.key==="Escape"&&open){toggle();return;}
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      }}
      aria-label={open ? "Collapse status" : "Expand status"}
      aria-expanded={open}
      className="block size-full cursor-pointer select-none rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
    >
      {state.size === "compact" ? (
        <DynamicContainer className="flex size-full items-center justify-center gap-2 px-3">
          <span className="text-sm font-medium tabular-nums text-foreground">
            <LiveNumber value={credits} locales="en-US" /> credits
          </span>
        </DynamicContainer>
      ) : (
        <DynamicContainer className="flex size-full items-center justify-between gap-4 px-3">
          <div className="flex flex-col items-start">
            <span className="twenty-label">
              {plan} plan
            </span>
            <span className="text-sm font-semibold tabular-nums text-foreground">
              <LiveNumber value={credits} locales="en-US" /> credits
            </span>
          </div>
          <div className="flex flex-col items-end gap-0.5">
            <span className="flex items-center gap-1.5 text-xs text-fg-tertiary">
              {radarActive} radar{radarActive === 1 ? "" : "s"} live
            </span>
            <Link
              href="/settings"
              onClick={(e) => e.stopPropagation()}
              className="text-xs font-medium text-primary hover:underline"
            >
              Manage
            </Link>
          </div>
        </DynamicContainer>
      )}
    </div>
  );
}

export function AgentIsland({
  credits,
  plan,
  radarActive,
}: {
  credits: number;
  plan: string;
  radarActive: number;
}) {
  return (
    // Sits at the right of the 52px view header (from 768px), so it never
    // floats over the card's content. The compact chip holds a fixed 148x32
    // slot; opened, it grows down and to the left from that corner.
    <div className="relative hidden h-8 w-37 shrink-0 md:block">
      <div className="absolute right-0 top-0 z-40">
        <DynamicIslandProvider initialSize="compact">
          <DynamicIsland
            id="agent-island"
            className="rounded-lg border-border bg-background text-foreground shadow-none"
          >
            <IslandBody credits={credits} plan={plan} radarActive={radarActive} />
          </DynamicIsland>
        </DynamicIslandProvider>
      </div>
    </div>
  );
}
