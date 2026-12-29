"use client";
import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SheetHeader, SheetTitle, SheetDescription, SheetBody } from "@/components/ui/sheet";
import { useSalesRead } from "@/components/dashboard/use-sales-read";
import { usd } from "@/lib/sales/amount";
import {
  explanation,
  next,
  state,
  when,
  type Action,
  type Page,
  type Mutate,
  type Entry,
} from "./plan-model";
import ui from "./plans.module.css";

type Props = {
  id: string;
  run: string | null;
  version: string;
  refresh: () => void;
  viewRun: (run: number | null) => void;
  mutate: Mutate;
  busy: boolean;
};
export function PlanRecord({ id, run, version, refresh, viewRun, mutate, busy }: Props) {
  const params = new URLSearchParams({ view: "research_plans", id, ...(run ? { run } : {}) });
  const { row, problem } = useSalesRead<Page>(params.toString(), version);
  const p = row?.items[0];
  const q = p?.spec;
  const cycle = p?.run;
  const note = p && explanation(p);
  return (
    <>
      <SheetHeader>
        <SheetTitle>{p?.name ?? "Research plan"}</SheetTitle>
        <SheetDescription>
          {p ? state(p) + " · " + p.completed + " of " + p.runs + " runs complete" : "Treg research"}
        </SheetDescription>
      </SheetHeader>
      <SheetBody className={ui.body}>
        {problem ? (
          <div className={ui.block} role="alert">
            <p>{problem}</p>
            <div className={ui.actions}>
              <Button size="sm" variant="outline" onClick={refresh}>
                Retry
              </Button>
              {run && (
                <Button size="sm" variant="outline" onClick={() => viewRun(null)}>
                  Latest run
                </Button>
              )}
            </div>
          </div>
        ) : !p || !q ? (
          <p role="status">Loading terms</p>
        ) : (
          <>
            <dl className={ui.facts}>
              <div>
                <dt>Source</dt>
                <dd>Treg via Admetos</dd>
              </div>
              <div>
                <dt>{q.domain ? "Company" : "Industry"}</dt>
                <dd>
                  {q.domain ?? q.industry}
                  {q.country ? ", " + q.country : ""}
                </dd>
              </div>
              <div>
                <dt>Accounts per run</dt>
                <dd>{q.accounts}</dd>
              </div>
              <div>
                <dt>People</dt>
                <dd>
                  {q.people ? (
                    <>
                      Up to {q.people} per account
                      <br />
                      {q.title} · {q.enrich ? "With enrichment" : "Search only"}
                    </>
                  ) : (
                    "Companies only"
                  )}
                </dd>
              </div>
              <div>
                <dt>Schedule</dt>
                <dd>
                  {q.cadence === "once"
                    ? "Once"
                    : q.runs + (q.cadence === "daily" ? " daily runs" : " weekly runs")}
                </dd>
              </div>
              {p.status !== "draft" && (
                <div>
                  <dt>Next run</dt>
                  <dd>{next(p)}</dd>
                </div>
              )}
              {p.expiresAt && (
                <div>
                  <dt>Approval ends</dt>
                  <dd>{when(p.expiresAt)}</dd>
                </div>
              )}
            </dl>
            <div className={ui.block}>
              <h3>Spending limits</h3>
              <dl className={ui.facts}>
                <div>
                  <dt>Per lookup</dt>
                  <dd>{usd(q.maxCallMicros)}</dd>
                </div>
                <div>
                  <dt>Per run</dt>
                  <dd>{usd(q.maxRunMicros)}</dd>
                </div>
                <div>
                  <dt>Maximum total</dt>
                  <dd>
                    <strong>{usd(p.lifetimeMicros)}</strong>
                  </dd>
                </div>
                <div>
                  <dt>Spent</dt>
                  <dd>
                    {usd(p.spentMicros)} · {p.calls} {p.calls === 1 ? "lookup" : "lookups"}
                  </dd>
                </div>
                {!!p.unresolved && (
                  <div>
                    <dt>Awaiting settlement</dt>
                    <dd>{usd(p.heldMicros)} held</dd>
                  </div>
                )}
              </dl>
              <p>
                Up to {p.steps} {p.steps === 1 ? "lookup" : "lookups"} per run.
                {p.maxMicros !== q.maxRunMicros && p.maxMicros
                  ? " The lookup limits cap each run at " + usd(p.maxMicros) + "."
                  : ""}{" "}
                <Link href="/sales?view=research">Workspace limits</Link> and the Admetos wallet also apply.
              </p>
              {note && <p className={ui.note}>{note}</p>}
            </div>
            <Decision key={p.id + ":" + p.revision} {...{ p, mutate, busy }} admin={!!row.admin} />
            {p.projectId && (
              <div className={ui.actions}>
                <Button variant="outline" size="sm" asChild>
                  <Link href={"/sales?projectId=" + p.projectId}>Review project</Link>
                </Button>
                <Button size="sm" variant="ghost" onClick={refresh}>
                  Refresh
                </Button>
              </div>
            )}
            {cycle && (
              <div className={ui.block}>
                <div className={ui.tools}>
                  <h3>Run {cycle.ordinal}</h3>
                  <div className={ui.actions}>
                    {cycle.ordinal > 1 && (
                      <Button size="sm" variant="outline" onClick={() => viewRun(cycle.ordinal - 1)}>
                        Previous
                      </Button>
                    )}
                    {cycle.ordinal < p.completed && (
                      <Button size="sm" variant="outline" onClick={() => viewRun(cycle.ordinal + 1)}>
                        Next
                      </Button>
                    )}
                    {run && (
                      <Button size="sm" variant="ghost" onClick={() => viewRun(null)}>
                        Latest
                      </Button>
                    )}
                  </div>
                </div>
                <p>
                  Started {when(cycle.startedAt)}.{" "}
                  {cycle.finishedAt
                    ? "Finished " + when(cycle.finishedAt) + "."
                    : cycle.executing
                      ? "Running."
                      : "Waiting to continue."}
                </p>
                {cycle.finishedAt && (
                  <p>
                    {cycle.companies} confirmed {cycle.companies === 1 ? "company" : "companies"} ·{" "}
                    {cycle.people} {cycle.people === 1 ? "person" : "people"} · {cycle.reviews} review{" "}
                    {cycle.reviews === 1 ? "task" : "tasks"}
                  </p>
                )}
                {cycle.reason === "budget" && p.reason !== cycle.reason && (
                  <p>The remaining budget could not cover another lookup.</p>
                )}
                {cycle.receipts?.length ? <Receipts run={cycle} projectId={p.projectId} /> : null}
              </div>
            )}
          </>
        )}
      </SheetBody>
    </>
  );
}
function Decision({ p, mutate, busy, admin }: { p: Entry; mutate: Mutate; busy: boolean; admin: boolean }) {
  const [closing, setClosing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [problem, fail] = useState("");
  if (p.status === "closed" || p.status === "complete") return null;
  const active = p.status === "active";
  async function apply(action: Action) {
    if (busy) return;
    fail("");
    try {
      await mutate(action, {
        id: p.id,
        revision: p.revision,
        ...(action === "approve" ? { specHash: p.specHash, confirmMicros: p.lifetimeMicros } : {}),
      });
    } catch (error) {
      fail(error instanceof Error ? error.message : "Refresh and try again.");
    }
  }
  const resume = p.status === "paused";
  const ended = p.reason === "expired";
  return (
    <div className={ui.block}>
      {p.setup && <p>
        <Link href={"/ai-sdr?id="+p.setup.id}>Review AI SDR setup, revision {p.setup.revision}</Link>.
        {" "}Approval covers Research only.
      </p>}
      {active ? (
        <>
          <p>Pausing stops new reservations. A lookup already in progress may still settle.</p>
          <div className={ui.actions}>
            <Button variant="outline" aria-busy={busy} onClick={() => apply("pause")}>
              Pause plan
            </Button>
          </div>
        </>
      ) : !admin ? (
        <p>A workspace admin must approve this plan before it can run.</p>
      ) : closing ? (
        <>
          <p>Closing permanently ends this plan. Its prior charges and review tasks remain available.</p>
          <div className={ui.actions}>
            <Button variant="destructive" aria-busy={busy} onClick={() => apply("close")}>
              Confirm close
            </Button>
            <Button variant="outline" onClick={() => setClosing(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          {!ended && (
            <>
              <h3>{resume ? "Review before resuming" : "Approve research"}</h3>
              <p>
                {resume
                  ? "The original spending limit and expiry still apply."
                  : "The first run becomes eligible immediately."}{" "}
                Matches create review tasks. There are no automatic imports or sends.
              </p>
              <div className={ui.check}>
                <Checkbox
                  ids={{ hiddenInput: "approve-total", label: "approve-label" }}
                  checked={confirmed}
                  onCheckedChange={(e) => setConfirmed(e.checked === true)}
                  aria-labelledby="approve-label"
                />
                <label htmlFor="approve-total" id="approve-label">
                  I approve up to {usd(p.lifetimeMicros)} in total across {p.runs}{" "}
                  {p.runs === 1 ? "run" : "runs"}.
                </label>
              </div>
            </>
          )}
          <div className={ui.actions}>
            {!ended && (
              <Button disabled={!confirmed} aria-busy={busy} onClick={() => apply("approve")}>
                {resume ? "Resume plan" : "Approve plan"}
              </Button>
            )}
            <Button variant="outline" onClick={() => setClosing(true)}>
              Close plan
            </Button>
          </div>
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}
function Receipts({ run, projectId }: { run: NonNullable<Entry["run"]>; projectId: string | null }) {
  return (
    <>
      <p>
        Review matches within six hours of each lookup. Check the full name and employer before importing.
      </p>
      <ol className={ui.receipts}>
        {run.receipts?.map((r) => {
          const [kind, index, person] = r.slot.split(".");
          const firm = Number(index) + 1;
          const title =
            kind === "market"
              ? "Company search"
              : kind === "company"
                ? "Company " + firm
                : kind === "people"
                  ? "Company " + firm + " / People"
                  : "Company " + firm + " / Profile " + (Number(person) + 1);
          return (
            <li key={r.id}>
              <div>
                <strong>{title}</strong>
                <p>
                  {r.state === "settled" && r.costMicros != null ? usd(r.costMicros) : r.state}
                  {r.reviewUntil
                    ? " · Review by " + when(r.reviewUntil)
                    : r.state === "settled"
                      ? " · No active review"
                      : ""}
                </p>
              </div>
              <div className={ui.actions}>
                {r.taskId && projectId && (
                  <Link href={"/sales?projectId=" + projectId + "&task=" + r.taskId}>Task</Link>
                )}
                {r.reviewUntil && <Link href={"/sales?view=research&request=" + r.id}>Review</Link>}
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}
