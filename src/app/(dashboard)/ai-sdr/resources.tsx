"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { shortDate } from "@/components/sales/use-setup";
import ui from "@/components/sales/setup.module.css";
import { Check, selected } from "./controls";
import { NumberField } from "./target";
import type { Fields, Overview } from "./types";

type Filter = "senderSearch" | "sourceSearch";
export type ResourceProps = Fields & {
  data: Overview;
  search: (field: Filter, text: string) => void;
};
function Search({
  field,
  search,
  data,
  label,
}: {
  field: Filter;
  search: ResourceProps["search"];
  data: Overview;
  label: string;
}) {
  const applied = data[field];
  const [text, write] = useState(applied);
  const sender = field === "senderSearch";
  const count = sender ? data.matchedSenders : data.matchedSources;
  const more = sender ? data.moreSenders : data.moreSources;
  return (
    <form
      className={ui.compact}
      onSubmit={(e) => {
        e.preventDefault();
        search(field, text.trim());
      }}
    >
      <label className={ui.field}>
        {label}
        <Input type="search" value={text} maxLength={100} onChange={(e) => write(e.target.value)} />
      </label>
      <div className={ui.tools}>
        <Button size="sm" type="submit" variant="outline" disabled={!text.trim() && !applied}>
          Find matches
        </Button>
        {applied && (
          <Button
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => {
              write("");
              search(field, "");
            }}
          >
            Clear search
          </Button>
        )}
        {applied && (
          <span role="status" className={ui.hint}>
            {more ? "Narrow the search to see all matches." : count === 1 ? "1 match." : count + " matches."}{" "}
            Selected items stay visible.
          </span>
        )}
      </div>
    </form>
  );
}

export function Evidence({ data, value: q, edit, disabled, search }: ResourceProps) {
  const pinned = q.sourceIds;
  const absent = pinned.filter((id) => !data.sources.some((s) => s.id === id));
  const stale = q.knowledgeRevision !== data.env.knowledgeRevision;
  return (
    <section className={ui.stack}>
      <div>
        <h2>Review evidence</h2>
        <p>
          Choose up to five statements to accompany this setup. The brief guides tone and targeting. Read the
          original source before citing a claim.
        </p>
      </div>
      <div className={ui.row}>
        <Link href="/knowledge" target="_blank" rel="noreferrer">
          Open Knowledge in a new tab
        </Link>
        <span className={ui.meta}>Selected revision {q.knowledgeRevision}</span>
      </div>
      {stale && (
        <div className={ui.tools}>
          <span>Knowledge is now at revision {data.env.knowledgeRevision}.</span>
          {!disabled && (
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => edit({ knowledgeRevision: data.env.knowledgeRevision })}
            >
              Use revision {data.env.knowledgeRevision}
            </Button>
          )}
        </div>
      )}
      {!!absent.length && (
        <div className={ui.tools}>
          <span>{absent.length} unavailable or expired</span>
          {!disabled && (
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => edit({ sourceIds: pinned.filter((id) => !absent.includes(id)) })}
            >
              Remove unavailable statements
            </Button>
          )}
        </div>
      )}
      {!disabled && (data.moreSources || !!data.sourceSearch) && (
        <Search field="sourceSearch" label="Find a statement" data={data} search={search} />
      )}
      {!data.sourceSearch && !data.sources.length && (
        <p>No current approvals. An admin can add statements in Knowledge.</p>
      )}
      <ul className={ui.list}>
        {data.sources.map((s) => (
          <li key={s.id} className={ui.compact}>
            <Check
              checked={pinned.includes(s.id)}
              label={s.statement}
              disabled={disabled || (pinned.length >= 5 && !pinned.includes(s.id))}
              onChange={(on) => edit({ sourceIds: selected(pinned, s.id, on) })}
            />
            <div className={ui.row}>
              <a href={s.url} target="_blank" rel="noreferrer">
                {new URL(s.url).hostname}
              </a>
              <small>Expires {shortDate(s.expiresAt)}</small>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function Senders({ data, value: q, edit, disabled, search }: ResourceProps) {
  const picked = q.mailboxIds;
  const { env } = data;
  const missing = picked.filter((id) => !env.senders.some((s) => s.id === id));
  return (
    <section className={ui.stack}>
      <div>
        <h2>Sender capacity</h2>
        <p>
          Model up to 32 senders. Warmup, inbox sync and workspace limits apply. These selections never enable
          sending.
        </p>
      </div>
      <div className={ui.row}>
        <Link href="/settings?tab=inboxes">Manage inboxes</Link>
        <Link href="/sales?view=domains">Request a mailbox</Link>
      </div>
      {!!missing.length && (
        <div className={ui.tools}>
          <span>{missing.length} unavailable</span>
          {!disabled && (
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => edit({ mailboxIds: picked.filter((id) => !missing.includes(id)) })}
            >
              Remove missing inboxes
            </Button>
          )}
        </div>
      )}
      {!disabled && (data.moreSenders || !!data.senderSearch) && (
        <Search field="senderSearch" label="Find a sender by email" data={data} search={search} />
      )}
      {!data.senderSearch && !env.senders.length && <p>No connected inboxes.</p>}
      <ul className={ui.list}>
        {env.senders.map((s) => (
          <li key={s.id} className={ui.row}>
            <Check
              checked={picked.includes(s.id)}
              label={s.email}
              disabled={disabled || (!picked.includes(s.id) && (picked.length >= 32 || !!s.issue))}
              onChange={(on) => edit({ mailboxIds: selected(picked, s.id, on) })}
            />
            <small>
              {s.issue ?? s.room + " available"} · {s.used} of {s.cap} used
            </small>
          </li>
        ))}
      </ul>
      <div className={ui.stack + " " + ui.tail}>
        <h2>Planning window</h2>
        <p>
          Times use the target market. The send engine also checks each recipient’s local hours and compliance
          rules.
        </p>
        <div className={ui.grid}>
          <NumberField
            label="Daily send target"
            min={0}
            max={500}
            disabled={disabled}
            value={q.dailySendLimit}
            onChange={(dailySendLimit) => edit({ dailySendLimit })}
          />
          <label className={ui.field}>
            Time zone
            <Input
              disabled={disabled}
              maxLength={80}
              list="sdr-zones"
              value={q.timezone}
              onChange={(e) => edit({ timezone: e.target.value })}
            />
            <datalist id="sdr-zones">
              {[
                ...new Set([
                  "UTC",
                  data.timezone,
                  "America/New_York",
                  "America/Los_Angeles",
                  "Europe/London",
                  "Europe/Berlin",
                  "Asia/Singapore",
                  "Australia/Sydney",
                ]),
              ].map((z) => (
                <option value={z} key={z} />
              ))}
            </datalist>
          </label>
          <NumberField
            label="Start hour (0 to 23)"
            min={0}
            max={23}
            disabled={disabled}
            value={q.startHour}
            onChange={(startHour) => edit({ startHour })}
          />
          <NumberField
            label="End hour (1 to 24)"
            min={1}
            max={24}
            disabled={disabled}
            value={q.endHour}
            onChange={(endHour) => edit({ endHour })}
          />
        </div>
        <fieldset className={ui.tools}>
          <legend className={ui.hint}>Days</legend>
          {[1, 2, 3, 4, 5, 6, 0].map((day) => (
            <Check
              key={day}
              checked={q.sendDays.includes(day)}
              label={days[day]}
              disabled={disabled}
              onChange={(on) => edit({ sendDays: selected(q.sendDays, day, on) })}
            />
          ))}
        </fieldset>
        <p>
          Workspace hours are {env.window.sendWindowStart}:00 to {env.window.sendWindowEnd}:00 on{" "}
          {env.window.sendWindowDays.map((d) => days[d]).join(", ")}.{" "}
          <Link href="/settings?tab=sending">Review sending policy</Link>
        </p>
      </div>
    </section>
  );
}
