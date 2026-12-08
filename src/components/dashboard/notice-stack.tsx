"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dismiss } from "@/components/jiggicons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { bannerStack, readMs, reducedMotion } from "@/lib/transitions";

export type Notice = {
  /** Stable per condition and value, so a dismissed notice returns when it changes. */
  id: string;
  text: string;
  action: { label: string; href: string };
};

const DISMISSED_KEY = "scalar:dismissed-notices";

function readDismissed(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(DISMISSED_KEY) ?? "[]");
  } catch {
    return [];
  }
}

/**
 * Account notices that need a person (an autopilot plan out of budget,
 * credits running low), stacked newest in front with the next peeking behind
 * (Transitions.dev banner stacking). Pointer over the stack, or focus inside
 * it, spreads it into a list. React owns which notices exist and their depth;
 * the kit controller only spreads and collapses.
 */
export function NoticeStack({ notices }: { notices: Notice[] }) {
  const stackRef = useRef<HTMLDivElement>(null);
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  const [leaving, setLeaving] = useState<string[]>([]);

  // Session dismissals live in the browser; nothing shows until they are read.
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDismissed(readDismissed()));
    return () => cancelAnimationFrame(frame);
  }, []);

  const shown = dismissed ? notices.filter((n) => !dismissed.includes(n.id)) : [];

  // Arrive with the kit's rise, once: flush the pre-open state, then release
  // it in the same task (as the kit's add() does).
  const arrived = useRef(false);
  useLayoutEffect(() => {
    if (arrived.current || !stackRef.current || shown.length === 0) return;
    arrived.current = true;
    if (reducedMotion()) return;
    for (const el of stackRef.current.querySelectorAll<HTMLElement>(".t-stack-banner")) {
      el.classList.add("is-enter");
      void el.offsetWidth;
      el.classList.remove("is-enter");
    }
  });

  // The banners are absolute; the stack takes the front banner's height.
  useLayoutEffect(() => {
    const stack = stackRef.current;
    const front = stack?.querySelector<HTMLElement>('[data-depth="0"]');
    if (stack) stack.style.minHeight = front ? `${front.offsetHeight}px` : "";
  });

  useEffect(() => {
    if (!stackRef.current || shown.length === 0) return;
    const ctl = bannerStack(stackRef.current);
    return () => ctl.destroy();
  }, [shown.length]);

  function dismiss(id: string) {
    setLeaving((l) => [...l, id]);
    window.setTimeout(
      () => {
        const next = [...readDismissed(), id];
        sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
        setDismissed(next);
        setLeaving((l) => l.filter((x) => x !== id));
      },
      reducedMotion() ? 0 : readMs("--stack-close", 250) + 60,
    );
  }

  if (shown.length === 0) return null;

  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-20 z-40 md:right-auto md:bottom-18 md:left-4 md:w-96 lg:bottom-4 lg:left-1/2 lg:-translate-x-1/2">
      <div ref={stackRef} className="t-stack pointer-events-auto" role="region" aria-label="Notices">
        {/* Oldest first in the DOM, newest in front (depth 0), the order the
            kit controller also reads. */}
        {shown.map((n, i) => {
          const depth = shown.length - 1 - i;
          const isLeaving = leaving.includes(n.id);
          return (
            <div
              key={n.id}
              data-depth={Math.min(depth, 2)}
              inert={isLeaving || depth > 2}
              className={cn(
                "t-stack-banner flex items-center gap-3 rounded-2xl border border-border bg-card py-1.5 pr-1.5 pl-3 text-sm text-foreground",
                isLeaving && "is-leaving",
              )}
            >
              <p className="min-w-0 flex-1">{n.text}</p>
              <Button variant="ghost" size="sm" asChild className="shrink-0">
                <Link href={n.action.href}>{n.action.label}</Link>
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => dismiss(n.id)}
                aria-label="Dismiss"
                className="shrink-0"
              >
                <Dismiss className="size-3.5" />
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
