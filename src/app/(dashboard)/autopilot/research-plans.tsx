"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useSalesRead } from "@/components/dashboard/use-sales-read";
import { useWorkspaceMarker } from "@/components/dashboard/account-controls";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Briefcase } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { usd } from "@/lib/sales/amount";
import { state, states, next, type Mutate, type Page } from "./plan-model";
import { NewPlan } from "./new-plan";
import { PlanRecord } from "./plan-record";
import ui from "./plans.module.css";

// Notifications carry no plan data. Coalesce bursts and refresh a visible
// tab periodically if the stream is unavailable or missed an update.
function useLiveVersion(stream: boolean) {
  const [version, set] = useState(0);
  const refresh = () => set((n) => n + 1);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let feed: EventSource | undefined;
    function invalidate() {
      if (document.hidden || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!document.hidden) set((v) => v + 1);
      }, 1800);
    }
    function connect() {
      if (document.hidden) {
        feed?.close();
        feed = undefined;
        return;
      }
      if (stream && !feed && typeof EventSource !== "undefined") {
        feed = new EventSource("/api/sales/stream");
        feed.onmessage = invalidate;
      }
    }
    function visible() {
      connect();
      invalidate();
    }
    connect();
    let tick = 0;
    const interval = setInterval(() => {
      if (feed?.readyState !== 1 || ++tick % 4 === 0) invalidate();
    }, 20000);
    document.addEventListener("visibilitychange", visible);
    return () => {
      feed?.close();
      clearInterval(interval);
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [stream]);
  return { version: String(version), refresh };
}

export function ResearchPlans({ stream }: { stream: boolean }) {
  const marker = useWorkspaceMarker();
  const search = useSearchParams();
  const plan = search.get("plan");
  const run = search.get("run");
  const before = search.get("before");
  const status = search.get("status") ?? "";
  const { version, refresh } = useLiveVersion(stream);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const filter = { ...(Object.hasOwn(states, status) && { status }), ...(before && { before }) };
  const query = new URLSearchParams({ view: "research_plans", ...filter }).toString();
  const { row, problem } = useSalesRead<Page>(query, version);
  function change(params: Record<string, string>) {
    const paramsString = new URLSearchParams(params).toString();
    window.history.replaceState(null, "", "/autopilot" + (paramsString ? "?" + paramsString : ""));
  }
  const close = () => {
    if (!lock.current) change(filter);
  };
  const mutate: Mutate = async (action, data) => {
    if (lock.current) throw new Error("A change is already in progress.");
    lock.current = true;
    setBusy(true);
    try {
      const res = await fetch("/api/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(marker ? { "x-scalar-view": marker } : {}) },
        body: JSON.stringify({ action: action + "_research_plan", data }),
      });
      const reply = await res.json();
      if (!res.ok) throw new Error(reply.error ?? "Check the current plan before retrying.");
      if (typeof reply.id !== "string") throw new Error("Check the plan list before retrying.");
      if (action === "propose") change({ plan: reply.id });
      refresh();
      playIconSound(Briefcase);
      return { id: reply.id };
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <div className={ui.top}>
        <h1>Autopilot</h1>
        <div className={ui.actions}>
          <Button asChild size="sm" variant="outline">
            <Link href="/agent">Ask Scalar</Link>
          </Button>
          <Button size="sm" onClick={() => change({ ...filter, plan: "new" })}>
            New research plan
          </Button>
        </div>
      </div>
      <section className={ui.list} aria-label="Treg research plans">
        <div className={ui.tools}>
          <h2>Treg research</h2>
          <div className={ui.actions}>
            <select
              aria-label="Filter plans by status"
              value={status}
              onChange={(e) => change(e.target.value ? { status: e.target.value } : {})}
            >
              <option value="">All statuses</option>
              {Object.entries(states).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <Button type="button" variant="ghost" size="sm" onClick={refresh}>
              Refresh
            </Button>
          </div>
        </div>
        {problem ? (
          <p className={ui.empty} role="alert">
            {problem}
          </p>
        ) : !row ? (
          <p className={ui.empty} role="status">
            Loading plans
          </p>
        ) : !row.items.length ? (
          <div className={ui.empty}>
            <h3>{status || before ? "No plans on this page" : "No research plans yet"}</h3>
            {status || before ? (
              <Button variant="outline" size="sm" onClick={() => change({})}>
                Show all plans
              </Button>
            ) : (
              <p>
                Choose a company or industry and a spending limit. After approval, Treg checks for matches and
                Scalar creates review tasks.
              </p>
            )}
          </div>
        ) : (
          <>
            <div className={ui.columns} aria-hidden="true">
              <span>Plan</span>
              <span>Status</span>
              <span>Runs</span>
              <span>Spent / limit</span>
              <span>Next run</span>
            </div>
            <ul>
              {row.items.map((p) => (
                <li key={p.id}>
                  <Link
                    href={"/autopilot?" + new URLSearchParams({ ...filter, plan: p.id }).toString()}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      change({ ...filter, plan: p.id });
                    }}
                    className={ui.item}
                  >
                    <strong>{p.name}</strong>
                    <span>{state(p)}</span>
                    <span>
                      <span className={ui.mobile}>Runs </span>
                      {p.completed} / {p.runs}
                    </span>
                    <span>
                      <span className={ui.mobile}>Spent </span>
                      {usd(p.spentMicros)} / {usd(p.lifetimeMicros)}
                      {p.heldMicros > 0 && <small>{usd(p.heldMicros)} held</small>}
                    </span>
                    <span>{next(p)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className={ui.foot}>
          <Link href="/sales?view=research">Research limits and receipts</Link>
          <Link href="/settings?tab=wallet">Wallet</Link>
          {before && (
            <Button size="sm" variant="ghost" onClick={() => change(status ? { status } : {})}>
              First page
            </Button>
          )}
          {row?.next && (
            <Button size="sm" variant="outline" onClick={() => change({ ...filter, before: row.next! })}>
              Older
            </Button>
          )}
        </div>
      </section>
      <Sheet
        open={!!plan}
        onOpenChange={({ open }) => {
          if (!open) close();
        }}
      >
        <SheetContent className={ui.sheet}>
          {plan === "new" ? (
            <NewPlan mutate={mutate} busy={busy} />
          ) : plan ? (
            <PlanRecord
              key={plan}
              id={plan}
              run={run}
              mutate={mutate}
              version={version}
              busy={busy}
              refresh={refresh}
              viewRun={(n) => change({ ...filter, plan, ...(n ? { run: String(n) } : {}) })}
            />
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}
