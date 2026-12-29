"use client";

import { useState } from "react";
import Link from "next/link";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { numberLink, useReport, type Context } from "./reads";
import type { Choices } from "@/lib/sales/outcomes/choices";
import s from "./outcomes.module.css";

type Row = Choices["items"][number];
type Kind = "campaign" | "mailbox";

export function useSelection(session: Context) {
  const [campaign, setCampaign] = useState(() =>
    session.campaigns.items.find((c) => c.id === session.campaign),
  );
  const [mailbox, setMailbox] = useState(() => session.mailboxes.items.find((c) => c.id === session.mailbox));
  return { campaign, mailbox, setCampaign, setMailbox };
}
export function Switch({
  outcomes = false,
  workspace = false,
  selection,
  busy,
  refresh,
}: {
  outcomes?: boolean;
  workspace?: boolean;
  selection?: ReturnType<typeof useSelection>;
  busy: boolean;
  refresh: () => void;
}) {
  const link = (outcome: boolean) => numberLink(outcome, selection?.campaign?.id, selection?.mailbox?.id);
  return (
    <div className={s.tabs}>
      <nav aria-label="Numbers">
        <Link aria-current={!workspace && !outcomes ? "page" : undefined} href={link(false)}>
          Activity
        </Link>
        <Link aria-current={outcomes ? "page" : undefined} href={link(true)}>
          Campaign outcomes
        </Link>
        <Link aria-current={workspace ? "page" : undefined} href="/analytics">
          Workspace
        </Link>
      </nav>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={refresh}>
        Refresh
      </Button>
    </div>
  );
}

function Select({
  session,
  kind,
  selected,
  change,
  required,
}: {
  session: Context;
  kind: Kind;
  selected?: Row;
  change: (r?: Row) => void;
  required: boolean;
}) {
  const label = kind === "campaign" ? "Campaign" : "Inbox";
  const initial = kind === "campaign" ? session.campaigns : session.mailboxes;
  const [term, setTerm] = useState("");
  const search = term.trim();
  const { value, error, wait, busy } = useReport<Choices>(
    session.marker,
    "1",
    search ? "/api/numbers/options" : null,
    { kind, term: search, selected: selected?.id },
  );
  const list = search ? value : initial;
  const options = list?.items.slice() ?? [];
  if (selected && !options.some((x) => x.id === selected.id)) options.push(selected);
  return (
    <div className={s.control}>
      <label>
        <span>{label}</span>
        <select
          value={selected?.id ?? ""}
          required={required}
          onChange={(e) => change(options.find((x) => x.id === e.target.value))}
        >
          {!required ? (
            <option value="">{kind === "campaign" ? "All campaigns" : "All inboxes"}</option>
          ) : !selected ? (
            <option value="">Choose campaign</option>
          ) : null}
          {options.map((x) => (
            <option value={x.id} key={x.id}>
              {x.label}
            </option>
          ))}
        </select>
      </label>
      {initial.more && (
        <>
          <Input
            type="search"
            maxLength={96}
            aria-label={"Search " + label.toLowerCase()}
            placeholder="Find by name or ID"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
          <small aria-live="polite">
            {error ??
              (wait
                ? "Retrying in " + wait + "s"
                : busy
                  ? "Searching"
                  : list?.more
                    ? "First 200 results. Narrow the search."
                    : search && options.length <= (selected ? 1 : 0)
                      ? "No other matches."
                      : "")}
          </small>
        </>
      )}
    </div>
  );
}
export function Filters({
  session,
  selection,
  required = false,
}: {
  session: Context;
  selection: ReturnType<typeof useSelection>;
  required?: boolean;
}) {
  return (
    <>
      <Select
        required={required}
        session={session}
        kind="campaign"
        selected={selection.campaign}
        change={selection.setCampaign}
      />
      <Select
        required={false}
        session={session}
        kind="mailbox"
        selected={selection.mailbox}
        change={selection.setMailbox}
      />
    </>
  );
}

export function Status({ error, wait, loading }: { error?: string; wait?: number; loading: boolean }) {
  if (error)
    return (
      <p role="alert" className={s.error}>
        {error}
      </p>
    );
  if (wait) return <p role="status">Waiting {wait}s for the next available read.</p>;
  if (loading) return <p role="status">Loading report...</p>;
  return null;
}
