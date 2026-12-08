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
      <div className="flex items-center gap-1 h-8 rounded-[8px] border border-border bg-background px-3">
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="block size-1.5 rounded-full bg-muted-foreground"
            animate={
              reduce
                ? {}
                : {
                    y: [0, -2, 0],
                    opacity: [0.4, 1, 0.4],
                  }
            }
            transition={{
              duration: 0.9,
              repeat: Infinity,
              delay: i * 0.18,
              ease: "easeInOut",
            }}
          />
        ))}
      </div>
    </div>
  );
}
