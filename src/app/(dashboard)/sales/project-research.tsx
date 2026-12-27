"use client";

import Link from "next/link";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { micros, usd } from "@/lib/sales/amount";
import type { Check } from "@/lib/sales/research-spec";
import type { Task } from "./project-forms";
import ui from "./projects.module.css";

export type Requirement = "manual" | "company" | "people";
export type Evidence = {
  revision: number;
  state: string;
  operationId?: string;
  costMicros?: number | null;
  reviewUntil?: string | null;
  mayApply?: boolean;
};

export function RequirementFields({
  value,
  choose,
  count,
}: {
  value: Requirement;
  choose: (v: Requirement) => void;
  count: number;
}) {
  const [amount, write] = useState("");
  const price = micros(amount, 250000);
  return (
    <>
      <div className={ui.inputs}>
        <label>
          Research evidence
          <select value={value} onChange={(e) => choose(e.target.value as Requirement)}>
            <option value="manual">Worker report</option>
            <option value="company">Treg company check</option>
            <option value="people">Treg people search</option>
          </select>
        </label>
        {value !== "manual" && (
          <label>
            Limit per lookup (USD)
            <Input
              value={amount}
              onChange={(e) => write(e.target.value)}
              name="maximum"
              placeholder="0.001"
              inputMode="decimal"
              required
              autoComplete="off"
            />
          </label>
        )}
        {value === "people" && (
          <>
            <label>
              Exact job title
              <Input name="targetRole" placeholder="Optional" maxLength={100} />
            </label>
            <label>
              Result limit
              <Input type="number" name="peopleCount" min={1} max={20} defaultValue={3} required />
            </label>
          </>
        )}
      </div>
      {value !== "manual" && (
        <p>
          {price && count > 0
            ? "Up to " + usd(price * count) + " for " + count + (count === 1 ? " domain. " : " domains. ")
            : "Enter a limit up to $0.25, with at most six decimal places. "}
          Each lookup needs separate authorization. Adding tasks costs nothing.
        </p>
      )}
    </>
  );
}

export function ResearchStep({
  task,
  admin,
  projectId,
  paused,
  evidence,
  now,
  perform,
  remaining,
}: {
  task: Task & { check: Check };
  admin: boolean;
  projectId: string;
  paused: boolean;
  evidence?: Evidence;
  now: number;
  perform: (name: string, params: object, message: string) => Promise<void>;
  remaining: number;
}) {
  const [confirm, ask] = useState(false);
  const { check, id: taskId, revision } = task;
  const title = {
    company: "Company check",
    people: "People search",
    workbookCompany: "Workbook company check",
    workbookEmail: "Workbook email lookup",
    workbookProfile: "Workbook contact check",
  }[check.mode];
  const latest = evidence?.revision === revision;
  const paid = evidence?.state === "settled";
  const running = latest && evidence?.state === "reserved";
  const leased = task.mine && task.state === "leased" && remaining > 0;
  const inReview = evidence?.reviewUntil && Date.parse(evidence.reviewUntil) > now;
  const recover = task.state === "held" && paid && inReview && evidence.mayApply;
  const allowed = admin && !paused && (leased || recover);
  const run = () => {
    ask(false);
    if (recover && evidence)
      void perform(
        "apply_research",
        { projectId, taskId, revision: evidence.revision, heldRevision: revision, check },
        "Receipt applied without a new charge.",
      );
    else void perform("run_research", { projectId, taskId, revision, check }, "Research checked.");
  };
  return (
    <div className={ui.researchStep}>
      <div className={ui.inline}>
        <strong>{title}</strong>
        <span>
          {admin && paid && evidence.costMicros != null
            ? usd(evidence.costMicros) + " charged"
            : "Up to " + usd(check.maxCostMicros)}
        </span>
      </div>
      <p>
        {[check.domain, check.title, check.limit ? "Up to " + check.limit + " people" : ""]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {!admin && (leased || task.state === "ready") && (
        <p>Requires an administrator or an agent with separate research approval.</p>
      )}
      {evidence && (
        <p>
          Research {evidence.state} for revision {evidence.revision}.
          {admin && paid && !inReview && " Saved matches unavailable."}
          {admin && paid && evidence.operationId && inReview && (
            <>
              {" "}
              <Link href={"/sales?view=research&request=" + encodeURIComponent(evidence.operationId)}>
                Review matches
              </Link>
            </>
          )}
          {admin && !paid && evidence.state !== "released" && (
            <>
              {" "}
              <Link href="/sales?view=research">Check request history</Link>
            </>
          )}
        </p>
      )}
      {paused && (leased || recover) && <p>Resume the project before applying this result.</p>}
      {allowed && (
        <>
          {recover ? (
            <p>Check the existing receipt again. Only a current match can release dependent work.</p>
          ) : running ? (
            <p>Wait for the provider receipt before continuing.</p>
          ) : latest ? (
            <p>Use this lease to check the saved receipt.</p>
          ) : (
            <p>Only verified results release dependent tasks. No contact will be saved or emailed.</p>
          )}
          <div className={ui.inline}>
            {recover || latest ? (
              <Button size="sm" variant="outline" onClick={run}>
                {recover ? "Apply existing receipt" : "Check lookup"}
              </Button>
            ) : confirm ? (
              <>
                <Button size="sm" variant="outline" onClick={() => ask(false)}>
                  Cancel
                </Button>
                <Button size="sm" onClick={run}>
                  Authorize up to {usd(check.maxCostMicros)}
                </Button>
              </>
            ) : (
              <Button size="sm" onClick={() => ask(true)}>
                Run through Admetos
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
