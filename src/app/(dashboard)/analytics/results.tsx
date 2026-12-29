"use client";
import Link from "next/link";
import { amount, bounds, minusDays, timeLabel } from "@/components/outreach/outcomes/format";
import { usd } from "@/lib/sales/amount";
import { labels, dayKeys, groups, duration, display, type Report } from "./format";
import ui from "./analytics.module.css";

function prior(r: Report["range"]) {
  const complete = r.observedUntil.slice(0, 10) > r.to;
  const last = complete ? minusDays(r.comparisonUntil.slice(0, 10), 1) : r.comparisonUntil.slice(0, 10);
  return (
    r.comparisonFrom.slice(0, 10) + " to " + last + (complete ? "" : " at " + r.comparisonUntil.slice(11, 16))
  );
}

export function Activity({ report: r }: { report: Report }) {
  return (
    <section className={ui.block}>
      <div>
        <h2>Workspace activity</h2>
        <p>
          {r.range.from} to {r.range.to}
          {r.range.observedUntil.slice(0, 10) === r.range.to &&
            " at " + r.range.observedUntil.slice(11, 16)}{" "}
          UTC
        </p>
        <p>Prior period, {prior(r.range)} UTC</p>
      </div>
      <div className={ui.scroll} role="region" aria-label="Workspace activity comparison" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Measure</th>
              <th scope="col">Current</th>
              <th scope="col">Prior</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group[0]}>
              {group.map((id) => {
                const m = r.metrics.find((row) => row.id === id)!;
                return (
                  <tr key={id}>
                    <th scope="row">{labels[id]}</th>
                    <td>{display(id, m.value)}</td>
                    <td>{display(id, m.previous)}</td>
                    <td>
                      {m.difference > 0 ? "+" : m.difference < 0 ? "-" : ""}
                      {display(id, Math.abs(m.difference))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
      <details>
        <summary>How activity is counted</summary>
        <p>
          Each period covers equal elapsed time. People, companies, pipeline entries and meetings use their
          creation dates. A logged meeting can take place later.
        </p>
        <p>
          Sent messages include follow-ups and replies. First emails count the initial step of cold outreach.
          Classified replies use the date received, even if the message they answer was sent earlier.
        </p>
        <p>
          Positive replies include interest and accepted offers without an opt-out. Delivery notices and
          automatic responses are excluded.
        </p>
      </details>
    </section>
  );
}

export function Delivery({ cohort: c }: { cohort: Report["cohort"] }) {
  if (c.state === "over_limit")
    return (
      <section className={ui.block}>
        <h2>Direct replies</h2>
        <p>
          The period contains {amount(c.accepted)} messages. Choose a shorter period with at most{" "}
          {amount(c.limit)} to check reply evidence. Activity totals cover the full period.
        </p>
      </section>
    );
  const p = c.possible;
  const d = c.diagnostics;
  return (
    <section className={ui.block}>
      <div>
        <h2>Direct replies</h2>
        <p>
          Within {c.horizonDays} {c.horizonDays === 1 ? "day" : "days"} of each message sent in the period.
        </p>
      </div>
      <div>
        <strong className={ui.figure}>
          {p && c.unknown < c.mature
            ? bounds(p.minimum / p.denominator, p.maximum / p.denominator)
            : c.state === "waiting"
              ? "Waiting"
              : c.state === "empty"
                ? "No eligible sends"
                : "Unknown"}
        </strong>
        <p>
          {c.mature
            ? amount(c.replies) +
              " confirmed among " +
              amount(c.mature) +
              " messages with a full reply window."
            : c.pending
              ? "No reply window has closed yet."
              : "A rate needs at least one eligible message."}
        </p>
      </div>
      <dl>
        <dt>Messages sent</dt>
        <dd>{amount(c.accepted)}</dd>
        <dt>Excluded</dt>
        <dd>{amount(c.excluded)}</dd>
        <dt>Window still open</dt>
        <dd>{amount(c.pending)}</dd>
        <dt>Outcome unknown</dt>
        <dd>{amount(c.unknown)}</dd>
        <dt>Direct replies</dt>
        <dd>{amount(c.replies)}</dd>
        <dt>Showed interest</dt>
        <dd>{amount(c.interested)}</dd>
        <dt>Opted out</dt>
        <dd>{amount(c.optOut)}</dd>
      </dl>
      {!!p && c.unknown > 0 && (
        <p>
          Between {amount(p.minimum)} and {amount(p.maximum)} could have a reply. The upper limit includes
          every unresolved outcome.
        </p>
      )}
      <details>
        <summary>Reply evidence</summary>
        <p>
          Each sent message counts at most once, including follow-ups. A direct reply must match the inbox,
          recipient and unique parent message ID. Missing evidence stays unresolved. Counts below can overlap.
        </p>
        <dl>
          <dt>Incomplete inbox coverage</dt>
          <dd>{amount(d.incomplete)}</dd>
          <dt>Missing or invalid ID</dt>
          <dd>{amount(d.broken)}</dd>
          <dt>Ambiguous ID</dt>
          <dd>{amount(d.ambiguous)}</dd>
          <dt>Reply without a parent ID</dt>
          <dd>{amount(d.unlinked)}</dd>
          <dt>Thread match only</dt>
          <dd>{amount(d.threadOnly)}</dd>
          <dt>Uncertain classification</dt>
          <dd>{amount(d.uncertain)}</dd>
          <dt>Automatic response</dt>
          <dd>{amount(d.automated)}</dd>
          <dt>Bounced</dt>
          <dd>{amount(d.bounces)}</dd>
          <dt>Reply after the window</dt>
          <dd>{amount(d.delayed)}</dd>
          <dt>Reply within a day</dt>
          <dd>{amount(d.underDay)}</dd>
        </dl>
      </details>
      <div>
        <Link href="/numbers?view=outcomes">Review first sends by campaign</Link>
      </div>
    </section>
  );
}
const channels = [
  ["member", "Member"],
  ["mcp", "Admetos and MCP"],
  ["internal", "In-app agent"],
  ["other", "Other or unassigned"],
] as const;
export function Work({ report: r }: { report: Report }) {
  const c = r.channels;
  return (
    <section className={ui.block}>
      <h2>Completed work</h2>
      <div className={ui.scroll} role="region" aria-label="Completed tasks by channel" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Channel</th>
              <th scope="col">Current</th>
              <th scope="col">Prior</th>
              <th scope="col">Median time</th>
            </tr>
          </thead>
          <tbody>
            {channels.map(([key, label]) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td>{amount(c.current[key])}</td>
                <td>{amount(c.previous[key])}</td>
                <td>{duration(c.medianSeconds[key])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        The final receipt identifies the channel. Median time includes waiting, from task creation to
        completion in the current period.
      </p>
      <div>
        <Link href="/sales">Review projects</Link>
      </div>
    </section>
  );
}

export function Spend({ report: r }: { report: Report }) {
  const { credits, research } = r.spend;
  return (
    <section className={ui.block}>
      <h2>Settled usage</h2>
      <dl>
        <dt>Local credits</dt>
        <dd>{amount(credits.local)}</dd>
        <dt>Admetos credits</dt>
        <dd>{amount(credits.admetos)}</dd>
        <dt>Research requests</dt>
        <dd>{amount(research.requests)}</dd>
        <dt>Research spend</dt>
        <dd>{usd(research.micros)}</dd>
        <dt>Of which delegated</dt>
        <dd>{usd(research.delegatedMicros)}</dd>
      </dl>
      <p>
        Research uses the request date and settled cost. Credit charges use the settlement date. Pending holds
        stay out of both totals.
      </p>
      <div className={ui.links}>
        <Link href="/settings?tab=wallet">Open wallet</Link>
        <Link href="/sales?view=research">Review research</Link>
      </div>
    </section>
  );
}
export function Daily({ report: r }: { report: Report }) {
  return (
    <details className={ui.daily}>
      <summary>Daily activity in UTC ({r.days.length})</summary>
      <p>Observed through {timeLabel(r.range.observedUntil)}. Daily CSV includes the same columns.</p>
      <div className={ui.scroll} role="region" aria-label="Daily activity" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              {dayKeys.map((k) => (
                <th key={k} scope="col">
                  {labels[k]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {r.days.map((day) => (
              <tr key={day.day}>
                <th scope="row">{day.day}</th>
                {dayKeys.map((k) => (
                  <td key={k}>{amount(day[k])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
