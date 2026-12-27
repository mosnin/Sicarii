"use client";

import { useState } from "react";
import Link from "next/link";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useLiveVersion } from "@/components/dashboard/use-live-version";
import type { Report } from "@/lib/sales/outcomes/report";
import type { Request } from "@/lib/sales/outcomes/contract";
import { Filters, Switch, Status, useSelection } from "./controls";
import { type Context, useReport } from "./reads";
import { Summary } from "./summary";
import { minusDays, names } from "./format";
import s from "./outcomes.module.css";

function validate(from: string, through: string, days: string, today: string) {
  if (!from || !through || through < from || through > today)
    return "Choose a start and end date through today.";
  if (Date.parse(through) - Date.parse(from) > 365 * 86400000) return "Select no more than 366 days.";
  if (!Number.isInteger(+days) || +days < 1 || +days > 90)
    return "Use a whole observation period of 1 to 90 days.";
}

export function Outcomes({ session }: { session: Context }) {
  const selection = useSelection(session);
  const [expanded, setExpanded] = useState(false);
  const [from, start] = useState(() => minusDays(session.today, 89));
  const [through, end] = useState(session.today);
  const [days, horizon] = useState("14");
  const [endpoint, select] = useState<Request["endpoint"]>("reply");
  const [unit, group] = useState<Request["unit"]>("recipient");
  const campaignId = selection.campaign?.id;
  const q = {
    campaignId,
    mailboxId: selection.mailbox?.id,
    from,
    through,
    horizonDays: +days,
    endpoint,
    unit,
    detail: true,
  };
  const invalid = validate(from, through, days, session.today);
  const { version, refresh } = useLiveVersion(session.stream, 15000);
  const { value, error, busy, wait } = useReport<Report>(
    session.marker,
    version,
    invalid || !campaignId ? null : "/api/numbers/outcomes",
    q,
  );

  return (
    <div className={s.page}>
      <div className={s.stack}>
        <h1 className="sr-only">Campaign outcomes</h1>
        <Switch outcomes selection={selection} refresh={refresh} busy={busy} />
        {campaignId ? (
          <div className={s.stack}>
            <div className={s.filterSummary}>
              <div>
                <strong>{selection.campaign?.label}</strong>
                <small>
                  {selection.mailbox?.label ?? "All inboxes"} · Per {unit}
                </small>
                <small>
                  {from} to {through} UTC
                </small>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-controls="outcome-filters"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "Hide filters" : "Filters"}
              </Button>
            </div>
            <div className={s.filters} id="outcome-filters" data-collapsed={!expanded}>
              <Filters session={session} required selection={selection} />
              <label>
                <span>First day, UTC</span>
                <Input
                  type="date"
                  value={from}
                  max={through || session.today}
                  onChange={(e) => start(e.target.value)}
                  required
                />
              </label>
              <label>
                <span>Last day, UTC</span>
                <Input
                  type="date"
                  value={through}
                  min={from}
                  max={session.today}
                  onChange={(e) => end(e.target.value)}
                  required
                />
              </label>
              <label>
                <span>Period in days</span>
                <Input
                  type="number"
                  value={days}
                  inputMode="numeric"
                  min={1}
                  max={90}
                  step={1}
                  required
                  onChange={(e) => horizon(e.target.value)}
                />
              </label>
              <label>
                <span>Count once per</span>
                <select
                  value={unit}
                  onChange={(e) => group(e.target.value === "company" ? "company" : "recipient")}
                >
                  <option value="recipient">Recipient</option>
                  <option value="company">Company</option>
                </select>
              </label>
              <label>
                <span>Outcome</span>
                <select value={endpoint} onChange={(e) => select(e.target.value as Request["endpoint"])}>
                  {Object.entries(names).map(([key, name]) => (
                    <option value={key} key={key}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <div className={s.actions}>
                <Button variant="ghost" size="sm" asChild>
                  <Link href={"/campaigns/" + encodeURIComponent(campaignId)}>Open campaign</Link>
                </Button>
              </div>
            </div>
            <Status loading={busy && !value} wait={wait} error={invalid ?? error} />
            {value && (
              <div aria-busy={busy}>
                <Summary key={JSON.stringify(q)} report={value} />
              </div>
            )}
          </div>
        ) : (
          <div className={s.empty}>
            <h2>Create a campaign to measure replies</h2>
            <p>
              Scalar matches responses to the first email sent to each recipient. You can also compare one
              recipient per company.
            </p>
            <Button variant="outline" size="sm" asChild>
              <Link href="/campaigns">Open campaigns</Link>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
