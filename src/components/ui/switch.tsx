"use client";

import { motion, useReducedMotion } from "motion/react";
import type React from "react";
import { cn } from "@/lib/utils";

/**
 * Switch - the one on/off control. Baby blue stays the on fill; what makes
 * the control visible is the edge and the thumb, both measured against the
 * surfaces they sit on (WCAG 1.4.11, 3:1):
 *  - on: `primary` fill inside a `primary-ink` edge (5.4:1 on white, 7.7:1 on
 *    the dark card), with a charcoal `primary-foreground` thumb (7.2:1 on the
 *    fill), the same rule as text on baby blue.
 *  - off: an empty track inside a `fg-tertiary` edge with a matching thumb
 *    (4.7:1 on white, 7.3:1 on the dark card).
 * Change the look here, never at a call site.
 */
export function Switch({
  checked,
  onCheckedChange,
  className,
  ...props
}: Omit<React.ComponentProps<"button">, "onChange" | "role" | "aria-checked"> & {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
}) {
  const reduce = useReducedMotion();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-state={checked ? "on" : "off"}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors",
        "before:absolute before:-inset-x-2 before:-inset-y-3.5 before:content-['']",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-ink focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress",
        checked ? "border-primary-ink bg-primary" : "border-fg-tertiary bg-transparent",
        className,
      )}
      {...props}
    >
      <motion.span
        layout
        aria-hidden
        transition={{ duration: reduce ? 0 : 0.15, ease: "easeOut" }}
        className={cn(
          "inline-block size-2.5 rounded-full",
          checked ? "ml-3.5 bg-primary-foreground" : "ml-0.5 bg-fg-tertiary",
        )}
      />
    </button>
  );
}
