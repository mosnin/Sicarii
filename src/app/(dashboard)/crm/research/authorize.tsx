"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Choice } from "@/components/ui/choice";
import type { Row } from "@/lib/sales/workbook/contract";
import { usd, micros } from "@/lib/sales/amount";
import { reasons } from "@/lib/sales/workbook/formula";
import { useData, useWrite } from "../views/client";
import { Check, Contents, Problem } from "../views/panel";
import { workspaceLink, pin, plural, usePages, type EditorData, type Plan, type Calculation } from "./shared";
import ui from "./workbook.module.css";

export type RunData = EditorData & {
  rows: Row[];
  result: Calculation;
  done: (message: string, runId?: string) => void;
};
export function Confirm({ session, book, catalog, rows, result, apply, done }: RunData & { apply: boolean }) {
  const write = useWrite(session);
  const [ack, confirm] = useState(false);
  const { summary: s } = result;
  async function send() {
    const answer = await write.submit("workbooks/" + (apply ? "apply" : "capture"), "POST", {
      workbook: pin(book),
      rows,
      review: result.review,
      ...(apply && { confirmed: true }),
    });
    if (answer)
      done(
        apply ? plural(answer.updated ?? 0, "value") + " updated." : "Run recorded. CRM data is unchanged.",
        answer.id,
      );
  }
  return (
    <Contents
      title={apply ? "Review CRM updates" : "Record calculation"}
      subtitle={
        apply
          ? "Scalar rechecks this revision, every source and its evidence before applying the changes."
          : "Keep the workbook revision, counts, issues and field history references. Row inputs and results stay out of the log."
      }
    >
      <fieldset disabled={write.busy} aria-busy={write.busy} className={ui.stack}>
        <strong>
          {book.name} / Revision {book.revision}
        </strong>
        <p>
          {plural(s.rows, "record")} · {plural(s.changes, "change")} · {s.unchanged} unchanged · {s.skipped}{" "}
          skipped
        </p>
        {s.blocked > 0 && (
          <p>{plural(s.blocked, "record")} with issues. Recording a run keeps the issue codes.</p>
        )}
        <ul className={ui.block}>
          {result.rows.map((r) => (
            <li key={r.id} className={ui.entry}>
              <strong>{r.name ?? "Unnamed record"}</strong>
              <span className={ui.meta}>{r.identity || r.id}</span>
              {r.proposals?.map((v) => (
                <div className={ui.value} key={v.column}>
                  <span>{catalog.get(v.fieldId)?.label ?? "Unavailable field"}</span>
                  {v.changed ? (
                    <>
                      <span>From {v.previous ?? "blank"}</span>
                      <strong>To {v.next}</strong>
                    </>
                  ) : (
                    <span>Unchanged</span>
                  )}
                </div>
              ))}
              {r.issues?.map((x) => (
                <p key={x.column}>
                  {x.column} / {reasons[x.issue]}
                </p>
              ))}
              {r.receipt && (
                <span>
                  {r.receipt.source} / {usd(r.receipt.costMicros)} previously paid
                </span>
              )}
            </li>
          ))}
        </ul>
        {apply && (
          <Check id="confirm-apply" checked={ack} onChange={confirm}>
            I reviewed the records and the proposed changes.
          </Check>
        )}
        <Problem text={write.error} />
        <div>
          <Button disabled={apply && !ack} onClick={send}>
            {write.busy ? "Saving..." : apply ? "Apply " + plural(s.changes, "change") : "Record run"}
          </Button>
        </div>
      </fieldset>
    </Contents>
  );
}

type Projects = { projects: { id: string; name: string; paused: boolean }[]; next?: string | null };
type Budget = {
  research: { remaining: number | null; agentRemaining: number; policy: { maxCallMicros: number } };
  cache: boolean;
  available: boolean;
};
const meanings: Record<string, string> = {
  assigned: "Already queued",
  current: "A current receipt is available",
  no_request: "No lookup required or missing prerequisite",
  suppressed: "Suppressed",
  eligible: "Eligible",
  identity: "Verify the record identity",
  address_required: "Verify a work address first",
  ambiguous: "Multiple CRM records match",
};
type Proposal = { projectId: string; maxCallMicros: number; includeReview: boolean };
export function Queue({ session, book, rows, version, result, done }: RunData) {
  const write = useWrite(session);
  const pages = usePages<string>();
  const path = "sales?" + (pages.value ? "cursor=" + pages.value : "");
  const projectList = useData<Projects>(session, path, version);
  const info = useData<Budget>(session, "sales?view=research", version);
  const [projectId, select] = useState("");
  const [amount, edit] = useState("");
  const [includeReview, choose] = useState(true);
  const [approved, approve] = useState<Proposal>();
  const [generation, renew] = useState(0);
  const maxCallMicros = micros(amount, 250000);
  const budget = info.value?.research;
  const limit = budget?.policy.maxCallMicros ?? 250000;
  const allowed = !!maxCallMicros && maxCallMicros <= limit;
  const project = projectList.value?.projects.find((p) => p.id === projectId);
  const q = { workbook: pin(book), rows, ...approved };
  const review = useData<Plan>(session, approved ? "workbooks/plan" : undefined, "", q, false, generation);
  const plan = review.value;
  const s = plan?.summary;
  function preview(e: FormEvent) {
    e.preventDefault();
    if (!project || !maxCallMicros || !allowed || project.paused) return;
    write.setError("");
    renew((n) => n + 1);
    approve({ projectId, includeReview, maxCallMicros });
  }
  async function queue() {
    if (!plan?.canQueue || !s || !approved || review.busy || review.error) return;
    const answer = await write.submit("workbooks/queue", "POST", {
      ...q,
      review: plan.review,
      confirmed: true,
    });
    if (answer) done(plural(answer.queued ?? 0, "lookup") + " queued. No charge at this step.", answer.id);
  }
  const options = (projectList.value?.projects ?? []).map((p) => ({
    value: p.id,
    label: p.name + (p.paused ? " (paused)" : ""),
    disabled: p.paused,
  }));
  return (
    <Contents
      title="Plan Treg lookups"
      subtitle="Queue missing evidence in a sales project. Only a worker with spending authority can run each check."
    >
      <fieldset className={ui.stack} aria-busy={write.busy} disabled={write.busy}>
        <p>
          {usd(book.version.definition.maxCostMicros - book.queuedMicros)} left to allocate on this revision.
          Queued limits count across every project.
        </p>
        {budget && (
          <p>
            Today in Scalar ·{" "}
            {budget.remaining == null ? "No workspace cap" : usd(budget.remaining) + " remaining"} ·{" "}
            {usd(budget.agentRemaining)} available to agents. Admetos checks its live wallet at execution.
          </p>
        )}
        {info.value && (!info.value.available || !info.value.cache) && (
          <p role="alert">
            Research or encrypted review is unavailable. Lookups cannot run until setup is complete.
          </p>
        )}
        {!approved ? (
          <form className={ui.stack} onSubmit={preview}>
            {options.length > 0 && (
              <Choice
                label="Sales project"
                value={projectId}
                options={options}
                placeholder="Select a project"
                onChange={select}
              />
            )}
            {pages.pager(projectList.value?.next, projectList.busy)}
            {!options.length && !projectList.busy && <p>No projects available on this page.</p>}
            <Link target="_blank" className={ui.link} href="/sales?view=projects">
              Manage projects in a new tab
            </Link>
            <label className={ui.field}>
              Limit per lookup (USD)
              <Input
                required
                inputMode="decimal"
                placeholder="0.001"
                autoComplete="off"
                value={amount}
                onChange={(e) => edit(e.target.value)}
              />
            </label>
            <p>Enter up to {usd(limit)} with at most six decimal places.</p>
            <Check id="review-tasks" checked={includeReview} onChange={choose}>
              Add a review task after each verified match
            </Check>
            <div>
              <Button type="submit" disabled={!project || project.paused || !allowed}>
                Review plan
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className={ui.apart}>
              <strong>{project?.name ?? "Sales project"}</strong>
              <Button variant="outline" size="sm" onClick={() => approve(undefined)}>
                Edit plan
              </Button>
            </div>
            {review.busy && <p role="status">Checking eligibility...</p>}
            {plan && s && (
              <>
                <p>
                  {plural(s.lookups, "lookup")} at up to {usd(s.maxCallMicros)} each ·{" "}
                  {plural(s.reviews, "review task")}
                </p>
                <strong>Maximum {usd(s.maximumMicros)}</strong>
                {!plan.capacity.perCallAllowed ? (
                  <Problem
                    text={
                      "The current per-call limit is " +
                      usd(plan.capacity.maxCallMicros) +
                      ". Lower the lookup amount and review again."
                    }
                  />
                ) : plan.capacity.waiting > 0 ? (
                  <p role="status" className={ui.caution}>
                    The remaining agent allowance covers {plan.capacity.fits} of {s.lookups} at this price.{" "}
                    Queued work may have to wait for funds. No money is reserved until a worker runs a lookup.
                  </p>
                ) : s.lookups > 0 ? (
                  <p>
                    These lookups fit the current agent allowance. Queueing saves work without reserving
                    funds.
                  </p>
                ) : null}
                {plan.paused && <Problem text="This project is paused." />}
                {s.remainingMicros < s.maximumMicros && (
                  <Problem text="This plan would exceed the remaining allocation. Reduce the batch or the per-call limit." />
                )}
                <ul className={ui.block}>
                  {plan.items.map((item, i) => (
                    <li key={item.id} className={ui.entry}>
                      <strong>{result.rows[i]?.name ?? item.id}</strong>
                      <span>{meanings[item.reason] ?? item.reason}</span>
                      {"source" in item && item.source && (
                        <p>
                          {item.domain} / {item.source}
                        </p>
                      )}
                      {"taskId" in item && item.projectId && item.taskId && (
                        <Link className={ui.link} href={workspaceLink(item.projectId, item.taskId)}>
                          Open {item.state} task
                        </Link>
                      )}
                      {"operationId" in item && item.operationId && (
                        <p>Choose Find evidence in the workbook to reuse a receipt.</p>
                      )}
                    </li>
                  ))}
                </ul>
                {plan.canQueue ? (
                  <div>
                    <Button onClick={queue} disabled={review.busy || !!review.error}>
                      {write.busy ? "Queuing..." : "Queue " + plural(s.lookups, "lookup")}
                    </Button>
                  </div>
                ) : (
                  !s.lookups && <p>No eligible missing evidence in this set.</p>
                )}
              </>
            )}
          </>
        )}
        <Problem text={info.error || projectList.error || review.error || write.error} />
      </fieldset>
    </Contents>
  );
}
