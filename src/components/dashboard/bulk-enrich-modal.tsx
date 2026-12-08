"use client";

import { useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Agents, Checkmark, Dismiss, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Button } from "@/components/ui/button";
import { AsciiField } from "@/components/dashboard/ascii-field";

type State = "confirm" | "running" | "done";

// Usage-aware confirmation modal with the signature ASCII aesthetic. Warns that
// bulk enrichment may consume more usage before it runs.
export function BulkEnrichModal({
  open,
  count,
  noun,
  state,
  resultText,
  onConfirm,
  onClose,
}: {
  open: boolean;
  count: number;
  noun: string;
  state: State;
  resultText?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && state !== "running") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, state, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
        >
          {/* Backdrop */}
          <button
            type="button"
            aria-label="Close"
            onClick={state === "running" ? undefined : onClose}
            className="absolute inset-0 cursor-default bg-black/30"
          />

          {/* Panel */}
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="relative w-full max-w-md overflow-hidden rounded-[8px] border border-border bg-card shadow-2xl"
          >
            <AsciiField className="pointer-events-none absolute inset-0 size-full opacity-[0.14] dark:opacity-30" />
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_0%,rgba(90,176,232,0.12),transparent_60%)]" />

            <div className="relative z-10 flex h-10 items-center justify-between border-b border-border px-3">
              <p className="font-brand text-xs uppercase tracking-[0.25em] text-primary/80">
                Scalar // Bulk enrich
              </p>
              {state !== "running" && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close"
                  className="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <Dismiss className="size-4" />
                </button>
              )}
            </div>

            <div className="relative z-10 p-4">

              {state === "done" ? (
                <>
                  <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                    <Checkmark animate="none" className="size-4 text-green-500" />
                    Done
                  </h2>
                  <p className="mt-1.5 text-sm text-muted-foreground">
                    {resultText ?? "Enrichment complete."}
                  </p>
                  <div className="mt-4 flex justify-end">
                    <Button onClick={onClose}>Close</Button>
                  </div>
                </>
              ) : (
                <>
                  <h2 className="text-base font-semibold text-foreground">
                    Enrich {count} {count === 1 ? noun : `${noun}s`}?
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                    This runs live data providers for every selected record and
                    <span className="text-foreground"> may consume more usage</span>.
                    Records already filled are skipped.
                  </p>
                  <div className="mt-4 flex justify-end gap-2">
                    <Button variant="outline" onClick={onClose} disabled={state === "running"}>
                      Cancel
                    </Button>
                    <Button
                      onClick={() => {
                        playIconSound(Agents);
                        onConfirm();
                      }}
                      disabled={state === "running"}
                    >
                      {state === "running" ? (
                        <>
                          <SpinnerArc animate="none" className="size-4 animate-spin" />
                          Enriching…
                        </>
                      ) : (
                        <>
                          <Agents className="size-4" />
                          Enrich {count}
                        </>
                      )}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
