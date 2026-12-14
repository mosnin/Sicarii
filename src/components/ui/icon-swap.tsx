import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Icon swap (Transitions.dev, through the Admetos motion kit): two icons share
 * one slot and cross over with a short blur and scale. Pure CSS
 * (src/app/transitions.css): `show` picks the visible icon and the browser
 * transitions between them. The hidden icon is aria-hidden; the control that
 * holds the slot carries the accessible name.
 *
 * Play a Jiggicon on the way in only when the person caused the change: keep
 * a ref on the incoming icon and call its play() in the same handler.
 */
export function IconSwap({
  show,
  a,
  b,
  className,
}: {
  show: "a" | "b";
  a: ReactNode;
  b: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("t-icon-swap", className)} data-state={show}>
      <span className="t-icon" data-icon="a" aria-hidden={show !== "a"}>
        {a}
      </span>
      <span className="t-icon" data-icon="b" aria-hidden={show !== "b"}>
        {b}
      </span>
    </span>
  );
}
