"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLiveVersion } from "@/components/dashboard/use-live-version";
import { useReport } from "@/components/outreach/outcomes/reads";
import { Switch, Status } from "@/components/outreach/outcomes/controls";
import { minusDays, timeLabel } from "@/components/outreach/outcomes/format";
import { analyticsRange } from "@/lib/analytics-range";
import { downloadDays, type Report } from "./format";
import { Activity, Delivery, Work, Spend, Daily } from "./results";
import base from "@/components/outreach/outcomes/outcomes.module.css";
import ui from "./analytics.module.css";

type Dates = { from: string; to: string; horizonDays: string };
function readFilters(params: URLSearchParams, today: string) {
  const single = (name: string, fallback: string) =>
    params.has(name) ? (params.getAll(name).length === 1 ? params.get(name)! : "") : fallback;
  const manual = params.has("from") || params.has("to");
  return {
    from: single("from", manual ? "" : minusDays(today, 29)),
    to: single("to", manual ? "" : today),
    horizonDays: single("horizonDays", "14"),
  };
}
function problem(filters: Dates, today: string) {
  if (!/^([1-9]|[1-8][0-9]|90)$/.test(filters.horizonDays)) return "Use 1 to 90 days to measure replies.";
  try {
    analyticsRange(new URLSearchParams(filters), new Date(today + "T23:59:59Z"));
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}
function Filters({ filters, today }: { filters: Dates; today: string }) {
  const [pending, edit] = useState<Dates | null>(null);
  const draft = pending ?? filters;
  const error = problem(draft, today);
  const changed =
    draft.from !== filters.from || draft.to !== filters.to || draft.horizonDays !== filters.horizonDays;
  function show(dates: Dates) {
    if (problem(dates, today)) return;
    const path = "/analytics?" + new URLSearchParams(dates);
    if (location.pathname + location.search !== path) window.history.pushState(null, "", path);
    edit(null);
  }
  return (
    <>
      <form
        className={ui.filters}
        onSubmit={(event) => {
          event.preventDefault();
          if (!error) show(draft);
        }}
      >
        <label>
          <span>From (UTC)</span>
          <Input
            type="date"
            required
            max={today}
            value={draft.from}
            onChange={(e) => edit({ ...draft, from: e.target.value })}
          />
        </label>
        <label>
          <span>Through (UTC)</span>
          <Input
            type="date"
            required
            max={today}
            value={draft.to}
            onChange={(e) => edit({ ...draft, to: e.target.value })}
          />
        </label>
        <label>
          <span>Reply window in days</span>
          <Input
            type="number"
            step={1}
            min={1}
            max={90}
            inputMode="numeric"
            required
            value={draft.horizonDays}
            onChange={(e) => edit({ ...draft, horizonDays: e.target.value })}
          />
        </label>
        <Button type="submit" size="sm" disabled={!changed || !!error}>
          Apply
        </Button>
        <div className={ui.presets} role="group" aria-label="Recent periods">
          {[7, 30, 90].map((n) => {
            const from = minusDays(today, n - 1);
            const active = filters.from === from && filters.to === today;
            return (
              <Button
                key={n}
                type="button"
                variant={active ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={active}
                onClick={() =>
                  show({
                    from,
                    to: today,
                    horizonDays: filters.horizonDays.match(/^([1-9]|[1-8][0-9]|90)$/)
                      ? filters.horizonDays
                      : "14",
                  })
                }
              >
                {n} days
              </Button>
            );
          })}
        </div>
      </form>
      {error ? (
        <p role="alert" className={base.error}>
          {error}
        </p>
      ) : changed ? (
        <p role="status" className={base.note}>
          Apply changes to update the report.
        </p>
      ) : null}
    </>
  );
}

export function WorkspaceAnalytics({
  marker,
  stream,
  today: initialDay,
}: {
  marker: string;
  stream: boolean;
  today: string;
}) {
  const [today, setToday] = useState(initialDay);
  const params = useSearchParams();
  const { version, refresh } = useLiveVersion(stream, 15000);
  const filters = readFilters(new URLSearchParams(params), today);
  const valid = !problem(filters, today);
  // Leave a rolling window unpinned so the database advances it at UTC
  // midnight. A bookmarked range stays fixed. Preserve an unsaved draft.
  const pinned = params.has("from") || params.has("to");
  const query = new URLSearchParams(pinned ? filters : { horizonDays: filters.horizonDays }).toString();
  const path = valid ? "/api/analytics?" + query : null;
  const { value: r, error, wait, busy } = useReport<Report>(marker, version, path);
  const observedDay = r?.asOf.slice(0, 10);
  if (observedDay && observedDay > today) setToday(observedDay);
  return (
    <div className={base.page}>
      <div className={base.stack}>
        <Switch workspace busy={busy || !valid} refresh={refresh} />
        <Filters key={query} filters={filters} today={today} />
        <Status loading={busy && !r} error={error} wait={wait} />
        {r && (
          <div className={ui.report} aria-busy={busy}>
            <header className={ui.header}>
              <div>
                <h1>{r.workspaceName}</h1>
                <p className={base.note}>
                  Updated <time dateTime={r.asOf}>{timeLabel(r.asOf)}</time>
                </p>
              </div>
              <Button size="sm" variant="outline" onClick={() => downloadDays(r)}>
                Download daily CSV
              </Button>
            </header>
            <div className={ui.split}>
              <Activity report={r} />
              <Delivery cohort={r.cohort} />
            </div>
            <div className={ui.split}>
              <Work report={r} />
              <Spend report={r} />
            </div>
            <Daily report={r} />
          </div>
        )}
      </div>
    </div>
  );
}
