"use client";

import { useEffect } from "react";
import { motion, useReducedMotion } from "motion/react";
import { preloadStreamReveal } from "@/components/reveal-03/streaming";
import { ScalarAvatar } from "./scalar-avatar";

/**
 * Animated "Scalar is thinking..." indicator shown while status === "submitted"
 * (before first tokens arrive). Three bouncing dots. While it shows, the
 * reveal-03 wave is loaded, so the first words of the reply stream in with it.
 */
export function ThinkingIndicator() {
  const reduce = useReducedMotion();

  useEffect(() => {
    if (!reduce) preloadStreamReveal();
  }, [reduce]);

  return (
    <div className="flex items-start gap-2 py-1">
      <ScalarAvatar active />
      <div className="flex items-center gap-1 h-8 rounded-[8px] border border-border bg-background px-3 text-sm text-muted-foreground">
        Thinking
      </div>
    </div>
  );
}
