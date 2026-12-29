"use client";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import ui from "@/components/sales/setup.module.css";
import { shortDate } from "@/components/sales/use-setup";
import { usd } from "@/lib/sales/amount";
import { target, type Overview, type Row } from "./types";

type Props = {
  row?: Row;
  data: Overview;
  view: Row["readiness"] | null;
  config: Row["config"];
  dirty: boolean;
  disabled: boolean;
  submit: () => void;
};
export function Review({ row, data, view, config, dirty, disabled, submit }: Props) {
  return (
    <section className={ui.stack}>
      <div>
        <h2>Research approval</h2>
        <p>
          Submit the saved target for review. A workspace admin separately approves the exact spending limit
          in Autopilot. This never enables automatic mail.
        </p>
      </div>
      <dl className={ui.facts}>
        <dt>Target</dt>
        <dd>{target(config)}</dd>
        <dt>Schedule</dt>
        <dd>{config.cadence === "once" ? "Once" : config.runs + " runs, " + config.cadence}</dd>
        <dt>Daily discovery</dt>
        <dd>{config.dailyDiscoveryLimit} records</dd>
        <dt>Knowledge</dt>
        <dd>
          Revision {config.knowledgeRevision} · {config.sourceIds.length} selected
        </dd>
        <dt>Inboxes</dt>
        <dd>{config.mailboxIds.length} selected</dd>
      </dl>
      {row?.plan && (
        <div className={ui.tools}>
          {row.editable ? (
            <Link href={"/autopilot?plan=" + row.plan.id}>View {row.plan.status} plan</Link>
          ) : (
            <p>Plan status · {row.plan.status}</p>
          )}
          {row.plan.projectId && <Link href={"/sales?projectId=" + row.plan.projectId}>Open project</Link>}
        </div>
      )}
      {(!row || dirty) && <p>Save this setup before submitting it for review.</p>}
      {row?.editable && data.admin && config.state === "DRAFT" && !dirty && (
        <div className={ui.compact}>
          {!view?.canPropose && (
            <p>
              Complete the research target, cover the run with the discovery limit and confirm current
              evidence.
            </p>
          )}
          <div>
            <Button size="sm" disabled={!view?.canPropose || disabled} onClick={submit}>
              Submit research for review
            </Button>
          </div>
        </div>
      )}
      {view && (
        <section className={ui.stack + " " + ui.tail}>
          <div>
            <h2>Operational checks</h2>
            <p>
              Research can be proposed before senders are ready. Recipient consent, suppression and delivery
              checks still apply.
            </p>
          </div>
          <dl className={ui.facts + " " + ui.checks}>
            {view.checks.map((check) => (
              <div key={check.key} className="contents">
                <dt>{check.label}</dt>
                <dd>{check.ok ? "Ready" : "Needs review"}</dd>
              </div>
            ))}
          </dl>
          <div className={ui.compact}>
            <strong>
              Up to {view.room} of {config.dailySendLimit} planned sends
            </strong>
            <p>
              Daily capacity if these inboxes are used only by this setup. Compare setups to account for
              shared inboxes.
            </p>
            <p>
              {view.window.open
                ? "Inside the planning window."
                : view.window.next
                  ? "Next opening at " + shortDate(view.window.next) + " in your local time."
                  : "No overlap with workspace office hours."}
            </p>
          </div>
        </section>
      )}
      {!!data.history.length && row && (
        <section className={ui.compact + " " + ui.tail}>
          <h2>Recent revisions</h2>
          <ol className={ui.list}>
            {data.history.map((h) => (
              <li key={h.revision}>
                <div className={ui.row}>
                  <strong>
                    Revision {h.revision} ·{" "}
                    {
                      (
                        {
                          create: "Created",
                          save: "Edited",
                          archive: "Archived",
                          restore: "Restored",
                          propose: "Proposed research",
                        } as Record<string, string>
                      )[h.action]
                    }
                  </strong>
                  <small>
                    {h.yours ? "You" : "Workspace delegate"} · {shortDate(h.savedAt)}
                  </small>
                </div>
                {h.review && (
                  <details>
                    <summary>Review snapshot</summary>
                    <dl className={ui.facts}>
                      <dt>At submission</dt>
                      <dd>{shortDate(h.review.checkedAt)}</dd>
                      <dt>Room across workspace</dt>
                      <dd>{h.review.workspaceRoom}</dd>
                      <dt>Room in this setup</dt>
                      <dd>{h.review.room}</dd>
                      <dt>Policy ceiling per call</dt>
                      <dd>{usd(h.review.allowance)}</dd>
                      <dt>Selected evidence</dt>
                      <dd>{h.review.sources.length}</dd>
                      <dt>Selected senders</dt>
                      <dd>{h.review.senders.length}</dd>
                    </dl>
                    {h.review.senders.map((sender) => (
                      <p key={sender.id}>
                        {data.env.senders.find((v) => v.id === sender.id)?.email ??
                          "Inbox " + sender.id.slice(0, 8)}{" "}
                        · {sender.room} of {sender.cap} available{sender.issue ? " · " + sender.issue : ""}
                      </p>
                    ))}
                    {h.review.sources.map((s) => (
                      <p key={s.id}>
                        Statement {s.id.slice(0, 8)} · Expiry {shortDate(s.expiresAt)}
                      </p>
                    ))}
                    {h.planId && (
                      <Link href={"/autopilot?plan=" + h.planId}>Research terms and receipts</Link>
                    )}
                  </details>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </section>
  );
}
