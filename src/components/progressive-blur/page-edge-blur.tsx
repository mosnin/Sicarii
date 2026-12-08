/**
 * <PageEdgeBlur>: the spec's fixed edge blur (specs/progressive-blur.md) as
 * a React component. The markup is the spec's, unchanged: one container per
 * edge, eight ordered `.layer` children. Styles live in progressive-blur.css
 * (load it globally). No JavaScript runs; there are no listeners, observers
 * or state, so it is a server component (no "use client").
 *
 *   <PageEdgeBlur />                 both edges (the spec's default)
 *   <PageEdgeBlur edges="bottom" />  one edge
 *
 * Render it ONCE, in the page shell, never per section, and never inside a
 * transformed ancestor (a transform changes what `position: fixed` is fixed
 * to). It is decorative: aria-hidden, pointer-events none.
 *
 * Stacking: above page content, below floating nav and controls. Set
 * `--progressive-blur-z` (or pass `zIndex`) between the two in the product's
 * scale; floating UI that must stay sharp and clickable needs a higher z-index.
 *
 * Scalar: named PageEdgeBlur because components/ui/progressive-blur.tsx is a
 * different, motion-based primitive (the agent marquee's soft edges).
 */

import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

export type ProgressiveBlurEdges = "both" | "top" | "bottom";

export type ProgressiveBlurProps = {
  edges?: ProgressiveBlurEdges;
  /** Overrides --progressive-blur-z for this instance. */
  zIndex?: number;
};

const LAYERS = [
  "blur-1",
  "blur-2",
  "blur-3",
  "blur-4",
  "blur-5",
  "blur-6",
  "blur-7",
  "blur-8",
] as const;

const SIDE_CLASS = { top: "top-blur", bottom: "bottom-blur" } as const;

function Edge({ side, style }: { side: "top" | "bottom"; style?: CSSProperties }) {
  return (
    <div className={cn("progressive-blur", SIDE_CLASS[side])} aria-hidden="true" style={style}>
      {LAYERS.map((layer) => (
        <div key={layer} className={cn("layer", layer)} />
      ))}
    </div>
  );
}

export function PageEdgeBlur({ edges = "both", zIndex }: ProgressiveBlurProps) {
  const style = zIndex === undefined ? undefined : ({ zIndex } as CSSProperties);
  return (
    <>
      {edges !== "bottom" && <Edge side="top" style={style} />}
      {edges !== "top" && <Edge side="bottom" style={style} />}
    </>
  );
}
