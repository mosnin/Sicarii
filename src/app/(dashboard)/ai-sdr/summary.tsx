"use client";

import Link from "next/link";
import { usd } from "@/lib/sales/amount";
import { shortDate } from "@/components/sales/use-setup";
import ui from "@/components/sales/setup.module.css";
import type { Overview, Row } from "./types";

export function WorkspaceLimits({ data }: { data: Overview }) {
  const { env } = data;
  return (
    <section className={ui.compact}>
      <h2>Workspace limits</h2>
      <dl className={ui.facts}>
        <dt>Daily sends used</dt>
        <dd>
          {data.used} of {data.maxDailySends}
        </dd>
        <dt>Knowledge</dt>
        <dd>Revision {env.knowledgeRevision}</dd>
        <dt>Research per call</dt>
        <dd>{env.allowance ? usd(env.allowance) : "No allowance"}</dd>
      </dl>
      {env.paused && <p>Sending is paused.</p>}
      {env.pending && <p>Process replies and finish syncing before sending.</p>}
      {!env.hasFooter && <p>Add a postal address and opt-out wording.</p>}
      {!env.connected && <p>Connect Research and its review store before approval.</p>}
      {!env.agentAccess && <p>Agent research purchases are disabled.</p>}
      <div>
        <Link href="/sales?view=research">Research budget</Link>
      </div>
      <div>
        <Link href="/settings?tab=sending">Sending policy</Link>
      </div>
      <p>Checked {shortDate(env.checkedAt)}</p>
    </section>
  );
}

export function PlanCosts({ readiness: r }: { readiness: Row["readiness"] }) {
  return (
    <section className={ui.compact}>
      <h2>Research ceiling</h2>
      {r.cost ? (
        <dl className={ui.facts}>
          <dt>Records per run</dt>
          <dd>{r.records}</dd>
          <dt>Calls per run</dt>
          <dd>Up to {r.cost.steps}</dd>
          <dt>Per run</dt>
          <dd>{usd(r.cost.maxMicros)}</dd>
          <dt>Total</dt>
          <dd>
            <strong>{usd(r.cost.lifetimeMicros)}</strong>
          </dd>
        </dl>
      ) : (
        <p>Complete the target to calculate spending.</p>
      )}
      <p>Research requires separate approval in Autopilot.</p>
    </section>
  );
}
