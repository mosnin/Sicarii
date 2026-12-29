"use client";

import { useEffect, useState } from "react";
import { useWorkspaceMarker } from "@/components/dashboard/account-controls";
import { ChevronRight } from "@/components/jiggicons";
import { Button } from "@/components/ui/button";
import { PROBES, type ProbeResult } from "@/lib/admetos/check-contract";
import type { ServiceReport, ServiceView } from "@/lib/admetos/service-checks";
import { Note, useLoad } from "./kit";

const guide = "https://docs.admetos.si/scalar/observability";
const link = "font-medium text-primary-ink underline underline-offset-2";
const cols =
  "grid grid-cols-[minmax(0,1fr)_5.5rem_3.5rem] items-center gap-1 sm:grid-cols-[minmax(0,1fr)_7rem_5.5rem_5rem]";
const time = (n: number) => new Date(n).toISOString().slice(11, 16) + " UTC";
const dateTime = (n: number) => new Date(n).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const count = (passed: number, total: number) => (total ? passed + "/" + total : "None");
const reason: Record<Exclude<ProbeResult, "http" | "ok">, string> = {
  document: "Wrong content",
  challenge: "Invalid prompt",
  network: "No response",
  timeout: "Timed out",
  size: "Too large",
};
function label(result: ProbeResult | null, status: number | null) {
  if (result === null) return "No reading";
  if (result === "ok") return "Passed";
  if (result === "http") return "HTTP " + status;
  return reason[result];
}

function Result({ row, report }: { row: ServiceReport["checks"][number]; report: ServiceReport }) {
  const [open, show] = useState(false);
  const [, path, code, title] = PROBES.find(([key]) => key === row.name)!;
  const fail = row.lastFailure;
  const id = "probe-" + row.name;
  const p95 = row.p95Ms !== null && row.passed >= 20 ? row.p95Ms + " ms" : "Pending";
  return (
    <li>
      <Button
        type="button"
        variant="list-row"
        size="bare"
        aria-label={
          title +
          " details, " +
          label(row.result, row.status) +
          ", " +
          row.passed +
          " of " +
          report.observed +
          " passed. 95th percentile " +
          p95
        }
        aria-controls={id}
        aria-expanded={open}
        onClick={() => show(!open)}
      >
        <span className={cols + " tabular-nums"}>
          <span className="flex items-center gap-1 font-medium text-foreground">
            <ChevronRight
              animate="none"
              aria-hidden
              className={"size-3 shrink-0 text-fg-tertiary" + (open ? " rotate-90" : "")}
            />
            {title}
          </span>
          <span
            className={
              row.result === null
                ? "text-fg-tertiary"
                : row.result === "ok"
                  ? "text-success"
                  : "font-medium text-destructive"
            }
          >
            {label(row.result, row.status)}
          </span>
          <span className="text-right">{count(row.passed, report.observed)}</span>
          <span className="hidden text-right sm:block">{p95}</span>
        </span>
      </Button>
      <div id={id} hidden={!open} className="space-y-1 px-3 pb-3 pl-7 text-xs text-fg-secondary">
        <p className="break-all font-mono">{path}</p>
        <p>
          Expected HTTP {code}
          {code === 401 ? " with a link to OAuth discovery" : ""}.
          {row.status !== null &&
            row.status > 0 &&
            " Received " + row.status + " in " + row.latencyMs + " ms."}
        </p>
        <p>
          In the last 24 hours, {report.observed - row.passed} failed and {report.expected - report.observed}{" "}
          were missing.
          {report.previous > 0
            ? " In the previous 24 hours, " + row.priorPassed + " of " + report.previous + " passed."
            : " No earlier readings for comparison."}
        </p>
        <p className="sm:hidden">
          {row.passed >= 20 ? "95th percentile latency was " + p95 + "." : "Latency estimate pending."}
        </p>
        {fail && (
          <p>
            The last failure was at {dateTime(fail.at)} ({label(fail.result, fail.status)}).
          </p>
        )}
      </div>
    </li>
  );
}

function Results({ report: r }: { report: ServiceReport }) {
  const failed = r.checks.filter((c) => c.result && c.result !== "ok").length;
  const headline = !r.latest
    ? "Waiting for the first reading"
    : r.checks[0].result === null
      ? "Latest reading missing"
      : failed
        ? failed + (failed === 1 ? " check failed" : " checks failed")
        : "All six checks passed";
  return (
    <>
      <div className="space-y-1 px-3 pb-3 text-fg-secondary">
        <p role="status" className="font-medium text-foreground">
          {headline}
        </p>
        {r.latest && <p>Last reading {dateTime(r.latest)}.</p>}
        <p>
          {r.observed} of {r.expected} intervals recorded in the last 24 hours. Next update at {time(r.next)}.
        </p>
      </div>
      {(r.observed > 0 || r.previous > 0) && (
        <>
          <div className={cols + " border-y border-border bg-muted/30 px-3 py-1.5 text-xs text-fg-tertiary"}>
            <span>Service</span>
            <span>Latest</span>
            <span className="text-right">Passed</span>
            <span className="hidden text-right sm:block">p95</span>
          </div>
          <ul className="divide-y divide-border">
            {r.checks.map((row) => (
              <Result key={row.name} row={row} report={r} />
            ))}
          </ul>
          <p className="border-t border-border px-3 py-2 text-xs text-fg-tertiary">
            {r.allPassed} intervals passed every check. Missing intervals are excluded. Latency shows the 95th
            percentile after 20 successful readings.
          </p>
        </>
      )}
    </>
  );
}

function History() {
  const { data, error, loading, reload } = useLoad<ServiceView>("/api/settings/service-checks");
  const report = data?.state === "available" ? data.report : null;
  const next = report && report.next - report.at;
  useEffect(() => {
    if (!next || loading || error) return;
    const due = Date.now() + next;
    const check = () => {
      if (document.visibilityState === "visible" && Date.now() >= due) void reload();
    };
    const timer = setTimeout(check, Math.max(30_000, next + 1500));
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [next, loading, error, reload]);
  return (
    <div className="border-t border-border" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-1 px-3 py-2">
        <h3 className="font-medium">
          {report ? (report.stage === "preview" ? "Preview site" : "Live site") : "Deployment history"}
        </h3>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void reload()}>
          {loading ? "Loading..." : "Refresh history"}
        </Button>
      </div>
      {error ? (
        <div className="px-3 pb-3">
          <Note tone="error">{error}</Note>
        </div>
      ) : report ? (
        <Results report={report} />
      ) : data?.state === "unconfigured" ? (
        <p className="px-3 pb-3 text-fg-secondary">
          Connect this deployment to the Cloudflare receiver to read service history.
        </p>
      ) : null}
      <div className="flex flex-wrap justify-between gap-1 border-t border-border px-3 py-2 text-xs text-fg-tertiary">
        <span>Public responses across all workspaces on this site.</span>
        <a className={link} href={guide}>
          Monitoring guide
        </a>
      </div>
    </div>
  );
}

export function ServiceChecks({ summaryStyle }: { summaryStyle: string }) {
  const marker = useWorkspaceMarker();
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className={summaryStyle}>
        Public service checks <span className="ml-1 font-normal text-fg-tertiary">Every 15 minutes</span>
      </summary>
      {open && <History key={marker} />}
    </details>
  );
}
