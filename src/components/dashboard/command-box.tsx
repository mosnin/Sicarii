"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

/**
 * CommandBox - the one thing. Type what you want in plain language ("find
 * fintech founders in NYC", "enrich stripe.com", "who's raising in climate")
 * and Scalar routes it to the right action and runs it. This is the front door:
 * one input instead of a control panel of tools. It posts to
 * /api/discover/route-intent, then hands off to /discover which auto-runs the
 * chosen tool and renders results in the existing pipeline.
 */

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { Agents, ArrowRight, SpinnerArc } from "@/components/jiggicons";
import { cn } from "@/lib/utils";

const EXAMPLES = [
  "find Series A fintech startups in NYC",
  "enrich stripe.com",
  "dentists in Austin with a phone number",
  "who is actively hiring for RevOps",
  "funding history for figma.com",
  "find the VP of Sales at notion.so",
];

export function CommandBox({ className }: { className?: string }) {
  const router = useRouter();
  const reduce = useReducedMotion();
  const [value, setValue] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exampleIdx, setExampleIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Rotate the example placeholder while the box is empty and idle.
  useEffect(() => {
    if (value || loading) return;
    const t = setInterval(() => setExampleIdx((i) => (i + 1) % EXAMPLES.length), 3200);
    return () => clearInterval(t);
  }, [value, loading]);

  async function submit(intent: string) {
    const q = intent.trim();
    if (!q || loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await workspaceFetch("/api/discover/route-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent: q }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.toolId) {
        // Never dead-end: hand the raw phrase to discover as a web search.
        router.push(`/discover?run=web-search&query=${encodeURIComponent(q)}`);
        return;
      }
      const params = new URLSearchParams({ run: data.toolId });
      for (const [k, v] of Object.entries(data.params ?? {})) {
        if (typeof v === "string" && v) params.set(k, v);
      }
      router.push(`/discover?${params.toString()}`);
    } catch {
      setError("Something went wrong. Try again.");
      setLoading(false);
    }
  }

  return (
    <div className={cn("w-full", className)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(value);
        }}
        className={cn(
          "group relative flex h-10 items-center gap-2 rounded-[8px] border border-border bg-background pl-2.5 pr-1 transition-[border-color,box-shadow] duration-100",
          "focus-within:border-primary focus-within:ring-3 focus-within:ring-primary/15",
        )}
      >
        <span className="text-fg-tertiary">
          {loading ? (
            <SpinnerArc animate="none" className="size-4 animate-spin" />
          ) : (
            <Agents animate="none" className="size-4" />
          )}
        </span>

        <div className="relative flex-1">
          <input
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            disabled={loading}
            aria-label="Tell Scalar what to find"
            className="w-full bg-transparent py-1.5 text-sm text-foreground outline-none placeholder:text-transparent"
          />
          {/* Animated placeholder: only when empty + idle */}
          {!value && !loading && (
            <div className="pointer-events-none absolute inset-0 flex items-center overflow-hidden text-sm">
              <span className="mr-1 text-fg-light">Try</span>
              <AnimatePresence mode="wait">
                <motion.span
                  key={exampleIdx}
                  initial={reduce ? false : { y: 6, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  exit={reduce ? { opacity: 0 } : { y: -6, opacity: 0 }}
                  transition={{ duration: 0.2, ease: "easeOut" }}
                  className="truncate text-fg-light"
                >
                  {EXAMPLES[exampleIdx]}
                </motion.span>
              </AnimatePresence>
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={!value.trim() || loading}
          aria-label="Run"
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-[4px] transition-colors",
            value.trim() && !loading
              ? "bg-primary text-primary-foreground hover:bg-[color-mix(in_oklab,var(--primary)_90%,black)]"
              : "bg-surface-2 text-fg-light",
          )}
        >
          <ArrowRight className="size-4" />
        </button>
      </form>

      <div className="mt-1.5 flex min-h-5 items-center gap-2 text-xs text-fg-tertiary">
        {error ? (
          <span className="text-destructive">{error}</span>
        ) : loading ? (
          <span>Routing your request...</span>
        ) : (
          <span>Ask in plain language. Scalar picks the right tool and runs it.</span>
        )}
      </div>
    </div>
  );
}
