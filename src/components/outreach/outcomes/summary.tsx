"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { Report } from "@/lib/sales/outcomes/report";
import { amount, bounds, downloadWeeks, names, observed, timeLabel } from "./format";
import { ScenarioForm } from "./scenario";
import s from "./outcomes.module.css";

export function Overview({ report: r }: { report: Report }) {
  const label = names[r.endpoint];
  const state = {
    empty: "No initial campaign sends match these dates and filters.",
    waiting: "All sends are still inside their observation period.",
    unknown: "Every mature send has unresolved evidence. A rate is unavailable.",
    historical:
      "No continuous inbox history covers a full observation period. Confirmed counts are a lower limit.",
    partial: "The observed range includes both extremes for unresolved outcomes.",
    observed: "Every mature send has an outcome under the selected matching rules.",
  }[r.state];
  return (
    <section className={s.panel} aria-labelledby="outcome-title">
      <div className={s.header}>
        <h2 id="outcome-title">
          {label} in {r.horizonDays} {r.horizonDays === 1 ? "day" : "days"}
        </h2>
        <small>
          As of <time dateTime={r.asOf}>{timeLabel(r.asOf)}</time>
        </small>
      </div>
      <div className={s.totals}>
        <div>
          <small>Observed rate</small>
          <strong>{observed(r)}</strong>
        </div>
        <div>
          <small>{label}</small>
          <strong>{amount(r.wins)}</strong>
        </div>
        <div>
          <small>Full period</small>
          <strong>{amount(r.mature)}</strong>
        </div>
        <div>
          <small>Still waiting</small>
          <strong>{amount(r.pending)}</strong>
        </div>
        <div>
          <small>Unresolved</small>
          <strong>{amount(r.unknown)}</strong>
        </div>
      </div>
      <p className={s.note}>{state}</p>
      {r.statistics && (
        <dl className={s.metrics}>
          <div>
            <dt>Estimated rate</dt>
            <dd>{bounds(...r.statistics.estimate)}</dd>
          </div>
          <div>
            <dt>95% confidence sequence</dt>
            <dd>{bounds(...r.statistics.confidence)}</dd>
          </div>
        </dl>
      )}
      {r.statistics && (
        <small>
          Repeated checks keep 95% coverage only for a prespecified, stable stream of independent outcomes.
          Treat retrospective filters as exploratory.
        </small>
      )}
    </section>
  );
}

function Evidence({ report: r }: { report: Report }) {
  const e = r.evidence;
  if (!e) return null;
  const sources = [
    ["Accepted initial sends", e.accepted],
    ["Self-addressed or invalid enrollment", e.excluded],
    ["Repeated contact or address", e.repeats],
    ...(r.unit === "company" ? [["Additional company recipients", e.sameCompany]] : []),
    ["Included first sends", r.observed],
  ] as const;
  const problems = [
    ["Incomplete sync history", e.incomplete],
    ["Missing inbox or invalid message ID", e.broken],
    ["Duplicate sending ID", e.ambiguous],
    ["Sender or classification unresolved", e.uncertain],
    ["No valid reply header", e.unlinked],
    ["Of those, thread match only", e.threadOnly],
  ] as const;
  const counts = [
    ["Direct replies", r.replies],
    ["Interested or accepted", r.interested],
    ["Opt-outs", r.optOut],
    ["Bounce notices", e.bounces],
    ["Automated responses", e.automated],
    ["First reply in under 24 hours", e.underDay],
    ...(r.horizonDays > 7 ? [["First reply in under 7 days", e.underWeek]] : []),
    ["First reply up to 30 days late", e.delayed],
  ] as const;
  return (
    <section className={s.panel} aria-labelledby="checks-title">
      <div className={s.header}>
        <h2 id="checks-title">Evidence</h2>
        <Link href="/settings?tab=inboxes">Inbox health</Link>
      </div>
      <dl className={s.metrics}>
        {counts.map(([name, n]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{amount(+n)}</dd>
          </div>
        ))}
      </dl>
      <details>
        <summary>Selection and match checks</summary>
        <div className={s.stack}>
          <dl className={s.metrics}>
            {sources.map(([name, n]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{amount(+n)}</dd>
              </div>
            ))}
          </dl>
          <dl className={s.metrics}>
            {problems.map(([name, n]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{amount(n)}</dd>
              </div>
            ))}
          </dl>
          <small>
            Each count refers to sends. A send can have more than one issue or response. A confirmed outcome
            counts once, even with other missing evidence.
          </small>
        </div>
      </details>
    </section>
  );
}

function Weeks({ report: r }: { report: Report }) {
  if (!r.weeks?.length) return null;
  return (
    <section className={s.panel} aria-labelledby="weeks-title">
      <div className={s.header}>
        <h2 id="weeks-title">By send week</h2>
        <Button variant="outline" size="sm" onClick={() => downloadWeeks(r)}>
          Export CSV
        </Button>
      </div>
      <div className={s.scroll} role="region" aria-labelledby="weeks-title" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Monday, UTC</th>
              <th scope="col">Included</th>
              <th scope="col">Full period</th>
              <th scope="col">{names[r.endpoint]}</th>
              <th scope="col">Unresolved</th>
              <th scope="col">Observed rate</th>
            </tr>
          </thead>
          <tbody>
            {r.weeks.map((w) => (
              <tr key={w.week}>
                <th scope="row">{w.week}</th>
                <td>{amount(w.observed)}</td>
                <td>{amount(w.mature)}</td>
                <td>{amount(w.wins)}</td>
                <td>{amount(w.unknown)}</td>
                <td>{observed(w)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>
        Only sends inside the selected dates count. A week can start before the first selected date.
      </small>
    </section>
  );
}

export function Summary({ report: r }: { report: Report }) {
  return (
    <div className={s.stack}>
      <div className={s.layout}>
        <div className={s.stack}>
          <Overview report={r} />
          <ScenarioForm report={r} />
        </div>
        <Evidence report={r} />
      </div>
      <Weeks report={r} />
      <details className={s.methods}>
        <summary>How Scalar matches replies and calculates estimates</summary>
        <div className={s.stack}>
          <p>
            The cohort uses first, provider-accepted campaign emails sent on the selected UTC days.
            Follow-ups, manual messages, uncertain sends and addresses of connected inboxes are excluded. A
            test recipient outside your inboxes cannot be detected automatically.
          </p>
          <p>
            Scalar takes the first campaign send per contact and one send per address in the selection.
            Company mode keeps the earliest of these sends for each current company, using the email domain
            when no company is linked. Shared domains can group unrelated people.
          </p>
          <p>
            Only inbound messages that reference a unique message ID in the same workspace and inbox, match
            the recipient and have a compatible contact and classification can count. Opt-outs count as
            replies. Interest records a classification. Confirm conversions separately.
          </p>
          <p>
            The period ends exactly {r.horizonDays} days after each send. A late reply stays outside the rate.
            If inbox history or matching is incomplete, Scalar shows the range from none to all unresolved
            sends having the selected outcome.
          </p>
          <p>
            The rate estimate uses a Jeffreys prior. The confidence sequence inverts a beta-mixture likelihood
            ratio. The planning range uses beta-binomial quantiles at 5% and 95%. Selection, drift or related
            outcomes can undermine the model. These numbers cannot establish causation or authorize contact.
          </p>
        </div>
      </details>
    </div>
  );
}
