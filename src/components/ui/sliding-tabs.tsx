"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { slidingTabs } from "@/lib/transitions";

/**
 * A segmented view switcher whose raised pill slides to the chosen view
 * (Transitions.dev tabs, through the Admetos motion kit). For views on one
 * page only: a switcher that changes the URL stays a set of links.
 * Arrow keys, Home and End move the selection.
 */
export function SlidingTabs<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode }[];
  label: string;
  className?: string;
}) {
  const bar = useRef<HTMLDivElement>(null);
  // The controller owns the pill and the keyboard; React owns which view is
  // chosen, so the latest options and handler are read through refs.
  const latest = useRef({ options, onChange });
  useEffect(() => {
    latest.current = { options, onChange };
  });

  useEffect(() => {
    if (!bar.current) return;
    const tabs = slidingTabs(bar.current, {
      onChange: (i) => {
        const next = latest.current.options[i];
        if (next) latest.current.onChange(next.value);
      },
    });
    return () => tabs.destroy();
  }, []);

  return (
    <div ref={bar} role="tablist" aria-label={label} className={cn("t-tabs text-sm", className)}>
      <span className="t-tabs-pill" aria-hidden="true" />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          className="t-tab"
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
