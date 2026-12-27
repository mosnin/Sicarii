"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { OperatingReport } from "@/lib/sales/operations";
import ui from "./operations.module.css";

const count = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format;
const pct = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 }).format;
const time = new Intl.NumberFormat(undefined, { style: "unit", unit: "millisecond" }).format;
const percent = (n: number) =>
  n > 0 && n < 0.001 ? "<" + pct(0.001) : n < 1 && n > 0.999 ? ">" + pct(0.999) : pct(n);
type Props = { report: OperatingReport; admin: boolean };
type ReviewItem = [number, string, string, string?, string?];
const settings = "/settings?tab=agent";
function quantity(n: number, one: string, many: string) {
  return count(n) + " " + (n === 1 ? one : many);
}

function Review({ report: r }: Props) {
  const { review: m, events: e, fleet: f } = r;
  const queue: ReviewItem[] = [
    [
      m.maybeSent,
      m.maybeSent === 1 ? "Unconfirmed send" : "Unconfirmed sends",
      "Verify the outcome with the provider. Do not retry the message.",
      "/outbox?view=failed",
      "Check delivery",
    ],
    [
      m.historyOverdue,
      m.historyOverdue===1?"CRM entry pending":"CRM entries pending",
      "Delivery recorded over 15 minutes ago. Check the CRM repair queue without resending.",
      "/outbox?view=history",
      "Review history",
    ],
    [
      m.failedMail,
      m.failedMail===1?"Failed delivery":"Failed deliveries",
      "Check the mailbox error and close after verification.",
      "/outbox?view=failed",
      "Open Outbox",
    ],
    [
      m.unresolved,
      "Unsettled research",
      "Verify the wallet receipt before releasing funds.",
      "/sales?view=research",
      "Check research",
    ],
    [
      m.delayed,
      "Research behind schedule",
      "At least 15 minutes late. Check Inngest and the latest run before retrying.",
      "/autopilot?status=active",
      "Check active plans",
    ],
    [
      m.stopped,
      "Research stopped",
      "Check the reason and review any open reservation before resuming.",
      "/autopilot?status=paused",
      "Review plans",
    ],
    [
      m.proposed,
      "Research awaiting approval",
      "Check the target, run count and maximum total spend.",
      "/autopilot?status=draft",
      "Review proposals",
    ],
    [
      e?.dropped ?? 0,
      e?.dropped === 1 ? "Undelivered event" : "Undelivered events",
      "Ask the Admetos operator to review delivery records.",
    ],
    [
      m.mailErrors + m.readingFailed,
      m.mailErrors + m.readingFailed === 1 ? "Inbox with errors" : "Inboxes with errors",
      "Check authentication and reply sync before sending.",
      "/settings?tab=inboxes",
      "Check inboxes",
    ],
    [
      m.catchingUp + m.staleInboxes,
      m.catchingUp + m.staleInboxes === 1 ? "Inbox awaiting sync" : "Inboxes awaiting sync",
      "Campaigns need a completed read within the last 30 minutes. Let any pending pages finish.",
      "/settings?tab=inboxes",
      "Check sync",
    ],
    [
      m.checkingReplies,
      m.checkingReplies === 1 ? "Reply pending checks" : "Replies pending checks",
      "New outreach waits until inbound messages have been checked for opt-outs.",
      "/inbox",
      "Open inbox",
    ],
    [
      f.held,
      f.held === 1 ? "Task on hold" : "Tasks on hold",
      f.expired
        ? count(f.expired) + " with an expired lease. Check for external effects."
        : "Review the last result before assigning again.",
      "#active-projects",
      "Find project",
    ],
    [
      f.overdue,
      f.overdue === 1 ? "Task past due" : "Tasks past due",
      "Check the project plan and any missing prerequisites.",
      "#active-projects",
      "Find project",
    ],
    [
      e?.overdue ?? 0,
      e?.overdue === 1 ? "Delayed event" : "Delayed events",
      "Queued for Admetos for over five minutes. Check the event worker.",
    ],
    [
      m.approvals,
      m.approvals === 1 ? "Pending approval" : "Pending approvals",
      "Read each email and verify the recipient.",
      "/outbox?view=waiting",
      "Review drafts",
    ],
    [
      m.heldMail,
      m.heldMail === 1 ? "Email on hold" : "Emails on hold",
      "Check the reason before resuming.",
      "/outbox?view=held",
      "View holds",
    ],
    [
      m.registrationReview,
      m.registrationReview === 1 ? "Registration to check" : "Registrations to check",
      "Verify the Cloudflare receipt before continuing.",
      "/sales?view=domains&queue=registration",
      "Check orders",
    ],
    [
      m.inboxRecovery,
      m.inboxRecovery === 1 ? "Inbox to recover" : "Inboxes to recover",
      "Check for a matching inbox before requesting another.",
      "/sales?view=domains&queue=recovery",
      "Review inboxes",
    ],
    [
      m.dns,
      "DNS setup",
      "Check the records in your DNS provider.",
      "/sales?view=domains&queue=dns",
      "Check DNS",
    ],
    [
      m.domains,
      "Mailbox setup",
      "Review address requests and authorizations.",
      "/sales?view=domains&queue=setup",
      "Check requests",
    ],
    [
      m.renewals,
      m.renewals === 1 ? "Domain nearing expiry" : "Domains nearing expiry",
      "Review renewals due in the next 30 days in Cloudflare.",
      "/sales?view=domains&queue=renewal",
      "Check dates",
    ],
  ];
  const rows = queue.filter(([n]) => n > 0);
  return (
    <section aria-labelledby="attention">
      <div className={ui.head}>
        <h2 id="attention">Needs review</h2>
        <span>Now</span>
      </div>
      {!rows.length ? (
        <p className={ui.empty}>No open reviews in the monitored queues.</p>
      ) : (
        <ul className={ui.list}>
          {rows.map(([n, label, hint, href, link]) => (
            <li key={label}>
              <strong>{count(n)}</strong>
              <span>{label}</span>
              <p>{hint}</p>
              {href && <Link href={href}>{link}</Link>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Order = "failed" | "denied" | "total" | "p95";
function Tools({ report: { calls: c } }: Props) {
  const [order, sort] = useState<Order>("failed");
  const tools = (c.tools ?? []).slice().sort((a, b) => (b[order] ?? -1) - (a[order] ?? -1));
  return (
    <section aria-labelledby="top-tools">
      <div className={ui.head}>
        <h2 id="top-tools">Tool activity</h2>
        {tools.length > 0 && (
          <label>
            Sort by
            <select aria-label="Sort tools" value={order} onChange={(e) => sort(e.target.value as Order)}>
              <option value="failed">Failures</option>
              <option value="denied">Refusals</option>
              <option value="total">Calls</option>
              <option value="p95">P95 latency</option>
            </select>
          </label>
        )}
        <Link href={settings}>Agent log</Link>
      </div>
      {tools.length === 0 ? (
        <p className={ui.empty}>No recorded tool calls in this window.</p>
      ) : (
        <div className={ui.frame}>
          <table aria-label="Tool activity">
            <thead>
              <tr>
                {(
                  [
                    ["tool", "Tool"],
                    ["total", "Calls"],
                    ["succeeded", "Succeeded"],
                    ["failed", "Failed"],
                    ["denied", "Refused"],
                    ["p95", "P95 (ms)"],
                  ] as const
                ).map(([key, label]) => (
                  <th scope="col" key={key} aria-sort={order === key ? "descending" : undefined}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tools.map((t) => (
                <tr key={t.tool}>
                  <th scope="row">
                    <code>{t.tool}</code>
                  </th>
                  <td data-label="Calls">{count(t.total)}</td>
                  <td data-label="Succeeded">{count(t.succeeded)}</td>
                  <td data-label="Failed" data-issue={t.failed > 0}>
                    {count(t.failed)}
                  </td>
                  <td data-label="Refused">{count(t.denied)}</td>
                  <td data-label="P95">
                    {t.p95 === null ? (
                      "No data"
                    ) : (
                      <>
                        {count(t.p95)}
                        <span className={ui.mobile}> ms</span>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {tools.length > 0 && (
        <p className={ui.note}>
          Up to eight tools with the most failures, then refusals and calls. Sorting applies to these rows.
        </p>
      )}
    </section>
  );
}

function Projects({ report: { fleet: f } }: Props) {
  return (
    <section aria-labelledby="active-projects">
      <div className={ui.head}>
        <h2 id="active-projects" tabIndex={-1}>
          Project queues
        </h2>
        <Link href="/sales">All projects</Link>
      </div>
      <p className={ui.summary}>
        {quantity(f.active, "active lease", "active leases")} · {quantity(f.slots, "slot", "slots")} on
        unpaused projects · {count(f.ready)} ready · {count(f.waiting)} waiting ·{" "}
        {quantity(f.paused, "paused project", "paused projects")}
      </p>
      {f.items?.length ? (
        <div className={ui.frame}>
          <table aria-label="Project queues">
            <thead>
              <tr>
                {["Project", "Active", "Ready", "Waiting", "Held", "Past due"].map((key) => (
                  <th scope="col" key={key}>
                    {key}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {f.items.map((p) => {
                const href = "/sales?projectId=" + encodeURIComponent(p.id);
                return (
                  <tr key={p.id}>
                    <th scope="row">
                      <Link href={href}>{p.name ?? p.id}</Link>
                      {p.paused && <span> Paused</span>}
                    </th>
                    <td data-label="Active">{count(p.active)}</td>
                    <td data-label="Ready">{count(p.ready)}</td>
                    <td data-label="Waiting">{count(p.waiting)}</td>
                    <td data-label="Held">
                      {p.held ? (
                        <Link href={href + "&state=held"} aria-label={"Review held tasks in " + p.name}>
                          {count(p.held)}
                        </Link>
                      ) : (
                        count(0)
                      )}
                    </td>
                    <td data-label="Past due">{count(p.overdue)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={ui.empty}>No outstanding tasks.</p>
      )}
      {!!f.items?.length && (
        <p className={ui.note}>
          Up to six open projects. Held and overdue work appears first. Past due includes any unfinished task
          with a missed deadline.
        </p>
      )}
    </section>
  );
}

export function Operations(props: Props) {
  const { report: r, admin } = props;
  const { calls: c, review: m, events: e, graph } = r;
  const [show, explain] = useState(false);
  return (
    <div className={ui.wrap}>
      <Review {...props} />
      <section aria-labelledby="performance">
        <div className={ui.head}>
          <h2 id="performance">Activity</h2>
          <div role="group" aria-label="Activity window" className={ui.range}>
            {[1, 6, 24].map((h) => (
              <Link
                key={h}
                aria-label={h === 1 ? "Last hour" : "Last " + h + " hours"}
                href={"/sales?view=operations&hours=" + h}
                aria-current={r.hours === h ? "true" : undefined}
                scroll={false}
              >
                {h}h
              </Link>
            ))}
          </div>
        </div>
        <dl className={ui.stats}>
          {(
            [
              ["Tasks finished", count(r.fleet.done)],
              ["Tool calls", count(c.total)],
              ["Succeeded", count(c.succeeded)],
              ["Failed", count(c.failed)],
              ["Refused", count(c.denied)],
              ["P95 latency", c.latencyMs ? time(c.latencyMs.p95) : "No data"],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div className={ui.explain}>
          <p>
            {count(c.mcp)} MCP · {count(c.internal)} in app
            {c.unknown > 0 ? " · " + count(c.unknown) + " outcomes unknown" : ""}
            {c.success ? " · " + percent(c.success.rate) + " of executed calls succeeded" : ""}
          </p>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            aria-expanded={show}
            aria-controls="methods"
            onClick={() => explain(!show)}
          >
            {show ? "Hide details" : "How it’s measured"}
          </Button>
        </div>
        <div hidden={!show} id="methods" className={ui.methods}>
          <p>
            Calls come from the workspace log. Assistant admissions and report reads are excluded. A
            successful call can return a hold. Check the receipt for the business outcome.
          </p>
          <p>
            {c.success
              ? "Among " +
                count(c.succeeded + c.failed) +
                " recorded executions, the 95% Wilson interval is " +
                percent(c.success.lower) +
                " to " +
                percent(c.success.upper) +
                ". Repeated calls may be correlated."
              : "No execution results in this window."}{" "}
            Refusals and missing outcomes are excluded from the rate.
          </p>
          <p>
            {c.latencyMs
              ? "Across " +
                count(c.measured) +
                " timed executions, median latency was " +
                time(c.latencyMs.p50) +
                ", P95 was " +
                time(c.latencyMs.p95) +
                " and P99 was " +
                time(c.latencyMs.p99) +
                "."
              : "No timed executions in this window."}{" "}
            P95 is the time at or below which 95% of measured calls finished.
          </p>
        </div>
      </section>
      <Tools {...props} />
      <Projects {...props} />
      <section aria-labelledby="delivery">
        <div className={ui.head}>
          <h2 id="delivery">Delivery and access</h2>
          <span>Now</span>
        </div>
        <dl className={ui.delivery}>
          <div>
            <dt>Agents</dt>
            <dd>
              <Link href={settings}>{m.agentAccess ? "Enabled" : "Off"}</Link>
            </dd>
          </div>
          <div>
            <dt>Sending</dt>
            <dd>
              <Link href="/settings?tab=sending">{m.sendingPaused ? "Paused" : "Subject to policy"}</Link>
            </dd>
          </div>
          <div>
            <dt>Inboxes</dt>
            <dd>
              <Link href="/settings?tab=inboxes">
                {count(m.activeInboxes)} active · {count(m.pausedInboxes)} paused · {count(m.mailErrors)} in
                error
              </Link>
            </dd>
          </div>
          <div>
            <dt>Research</dt>
            <dd>
              <Link href="/sales?view=research">
                {count(m.research)} pending · {quantity(m.unresolved, "receipt check", "receipt checks")}
              </Link>
            </dd>
          </div>
          <div>
            <dt>Autopilot</dt>
            <dd>
              <Link href="/autopilot">
                {count(m.scheduled)} active · {count(m.proposed)} proposed · {count(m.delayed)} late
              </Link>
            </dd>
          </div>
          <div>
            <dt>Admetos events</dt>
            <dd>
              {e
                ? count(e.pending) + " pending · " + count(e.dropped) + " undelivered"
                : "No workspace connection"}
            </dd>
          </div>
          <div>
            <dt>Neo4j sync</dt>
            <dd>
              {!graph ? (
                "Off"
              ) : !graph.lastSync ? (
                "Awaiting first sync"
              ) : (
                <time dateTime={graph.lastSync}>{new Date(graph.lastSync).toLocaleString()}</time>
              )}
              {admin && (
                <>
                  {" "}
                  · <Link href={settings}>Manage</Link>
                </>
              )}
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
