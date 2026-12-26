"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "motion/react";
import { CheckmarkCircle, ChevronDown, Pause, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { playSuccessCheck } from "@/lib/transitions";

type Category = "discovery" | "enrichment" | "outreach" | "other";
type Status = "draft" | "approved" | "active" | "paused" | "exhausted" | "completed";

export interface AutopilotPlanCardProps {
  plan: {
    id: string;
    name: string;
    cadence: string;
    status: Status;
    totalCredits: number;
    discoveryQuery: string | null;
    pausedReason: string | null;
    lastRunAt: Date | string | null;
    allocations: { category: Category; allocated: number; spent: number;held:number }[];
    runs: {
      id: string;
      category: Category;
      action: string;
      creditsSpent: number;
      summary: string | null;
      createdAt: Date | string;
    }[];
  };
  admin:boolean;
  delay?: number;
}

const CATEGORY_LABEL: Record<Category, string> = {
  discovery: "Discovery",
  enrichment: "Enrichment",
  outreach: "Outreach",
  other: "Other",
};

const STATUS_STYLE: Record<Status, string> = {
  draft: "bg-muted text-muted-foreground",
  approved: "bg-tag-blue-bg text-tag-blue",
  active: "bg-tag-blue-bg text-tag-blue",
  paused: "bg-tag-orange-bg text-tag-orange",
  exhausted: "bg-tag-orange-bg text-tag-orange",
  completed: "bg-muted text-muted-foreground",
};

// The one dashboard surface for a budgeted autopilot plan: budget bars per
// category, the run ledger ("what your autopilot did"), and the two actions a
// human can take - Approve (draft/paused/exhausted -> active) and Pause
// (active/approved -> paused). Both POST to session-gated REST routes and
// then router.refresh() the server-rendered parent instead of managing local
// fetched state here.
export function AutopilotPlanCard({ plan, admin, delay = 0 }: AutopilotPlanCardProps) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The success check plays once the server has confirmed an approval.
  const [approvedNow, setApprovedNow] = useState(false);
  const checkRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!approvedNow || !checkRef.current) return;
    let live = true;
    playSuccessCheck(checkRef.current).then(() => {
      window.setTimeout(() => live && setApprovedNow(false), 1600);
    });
    return () => {
      live = false;
    };
  }, [approvedNow]);

  const held=plan.allocations.reduce((n,a)=>n+a.held,0);
  const canApprove=admin&&held===0&&["draft","paused","exhausted"].includes(plan.status);
  const canPause = plan.status === "active" || plan.status === "approved";
  const totalSpent = plan.allocations.reduce((s, a) => s + a.spent, 0);

  async function act(action: "approve" | "pause") {
    setBusy(true);
    setNote(null);
    try {
      const res = await workspaceFetch(`/api/autopilot-plans/${plan.id}/${action}`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setNote(d.error ?? `Couldn't ${action} the plan.`);
      else {
        if (action === "approve") {
          playIconSound(CheckmarkCircle);
          setApprovedNow(true);
        }
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, delay }}
    >
      <div className="rounded-[8px] border border-border bg-card">
        <div className="flex flex-col justify-between gap-3 p-3 sm:flex-row sm:items-start">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-sm font-medium text-foreground">{plan.name}</p>
              <span className="inline-flex h-5 items-center rounded-[4px] bg-muted px-1.5 text-xs font-medium capitalize text-muted-foreground">
                {plan.cadence}
              </span>
              <span className={cn("inline-flex h-5 items-center rounded-[4px] px-1.5 text-xs font-medium capitalize", STATUS_STYLE[plan.status])}>
                {plan.status}
              </span>
              {approvedNow && (
                <span ref={checkRef} className="t-success-check text-success" role="img" aria-label="Approved">
                  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
                    <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              )}
            </div>
            {plan.discoveryQuery && (
              <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{plan.discoveryQuery}</p>
            )}
            {plan.pausedReason && (plan.status === "paused" || plan.status === "exhausted") && (
              <p className="mt-1 text-xs text-warning">{plan.pausedReason}</p>
            )}
            <p className="mt-1 text-xs tabular-nums text-muted-foreground">
              {totalSpent.toLocaleString()} / {plan.totalCredits.toLocaleString()} credits this window
              {held>0&&` · ${held.toLocaleString()} held`}
              {plan.lastRunAt ? ` · last ran ${new Date(plan.lastRunAt).toLocaleDateString()}` : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {canApprove && (
              <Button size="sm" onClick={() => act("approve")} disabled={busy}>
                {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <CheckmarkCircle className="size-4" />}
                Approve
              </Button>
            )}
            {canPause && (
              <Button size="sm" variant="outline" onClick={() => act("pause")} disabled={busy}>
                {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Pause className="size-4" />}
                Pause
              </Button>
            )}
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              aria-expanded={expanded}
              aria-label="Budget and run history"
              className="inline-flex size-7 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ChevronDown className={cn("size-4 transition-transform", expanded && "rotate-180")} />
            </button>
          </div>
        </div>

        {note && <p className="px-3 pb-2 text-xs text-destructive">{note}</p>}

        <AnimatePresence>
          {expanded && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18 }}
              className="overflow-hidden border-t border-border"
            >
              <div className="space-y-4 p-3">
                <div className="space-y-3">
                  {plan.allocations.map((a) => (
                    <BudgetBar key={a.category} allocation={a} />
                  ))}
                </div>

                <div>
                  <p className="twenty-label mb-1.5">
                    What your autopilot did
                  </p>
                  {plan.runs.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No runs yet.</p>
                  ) : (
                    <ul className="divide-y divide-border rounded-[8px] border border-border">
                      {plan.runs.map((r) => (
                        <li key={r.id} className="px-3 py-2 text-sm">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-foreground">{r.summary ?? r.action}</span>
                            <span className="shrink-0 tabular-nums text-muted-foreground">
                              {r.creditsSpent > 0 ? `${r.creditsSpent} credits` : "free"}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {CATEGORY_LABEL[r.category]} · {new Date(r.createdAt).toLocaleString()}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

function BudgetBar({ allocation }: { allocation: { category: Category; allocated: number; spent: number;held:number } }) {
  const pct = allocation.allocated > 0 ? Math.min(100, Math.round((allocation.spent / allocation.allocated) * 100)) : 0;
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-sm">
        <span className="font-medium text-foreground">{CATEGORY_LABEL[allocation.category]}</span>
        <span className="tabular-nums text-muted-foreground">
          {allocation.spent.toLocaleString()} / {allocation.allocated.toLocaleString()}{allocation.held>0&&` · ${allocation.held.toLocaleString()} held`}
        </span>
      </div>
      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full transition-all", pct >= 100 ? "bg-warning" : "bg-primary")}
          style={{ width: `${pct}%` }}
        />
        {allocation.held>0&&allocation.allocated>0&&<div className="h-full bg-warning" style={{width:`${100*allocation.held/allocation.allocated}%`}}/>}
      </div>
    </div>
  );
}
