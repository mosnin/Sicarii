"use client";

import { useEffect, useState } from "react";
import { LiveNumber } from "@/components/number-flow/LiveNumber";

interface CountUpProps {
  value: number;
  /** Kept for existing call sites; NumberFlow owns the timing now. */
  duration?: number;
  className?: string;
}

/**
 * A number that rolls to its value on arrival and again whenever it changes,
 * through the one number primitive (`LiveNumber`, NumberFlow). NumberFlow
 * follows prefers-reduced-motion itself: the value then changes without the roll.
 */
export function CountUp({ value, className }: CountUpProps) {
  const [shown, setShown] = useState(0);
  useEffect(() => setShown(value), [value]);
  return <LiveNumber value={shown} className={className} locales="en-US" />;
}
