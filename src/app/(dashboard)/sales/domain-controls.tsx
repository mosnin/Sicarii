"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Copy } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Input } from "@/components/ui/input";
import { useSalesRead } from "@/components/dashboard/use-sales-read";
import styles from "./sales.module.css";
import filters from "./projects.module.css";
import ui from "./domains.module.css";

export type Entry = {
  id: string;
  address: string;
  domain: string;
  state: string;
  revision: number;
  updatedAt: string;
  createdAt: string;
  maxCents: number | null;
  approvedUntil: string | null;
  registrationStatus: string | null;
  nextCheckAt: string | null;
  registeredUntil: string | null;
  autoRenew: boolean | null;
  inbox?: string;
};
type RecordSet = { type: string; name: string; value: string; priority?: number; status: string }[];
export type MailAction = {
  id?: string;
  state?: string;
  address?: string;
  domain?: string;
  cents?: number;
  revision?: number;
  records?: RecordSet;
  verified?: boolean;
};
type Act = (action: string, data: object, message: string) => Promise<MailAction | undefined>;
type Connection = { admin: boolean; registrar: boolean; provider: boolean };
type Props = Connection & {
  rows: Entry[];
  q: string;
  filter: (value: string) => void;
  queue: string;
  onQueue: (value: string) => void;
  selected: string;
  select: (id: string) => void;
  act: Act;
  updated: string;
};

const labels: Record<string, string> = {
  requested: "Requested",
  registering: "Confirm order",
  check_registration: "Registering",
  registration_failed: "Order failed",
  registered: "Registered",
  dns: "DNS setup",
  approved: "Approved",
  provisioning: "Confirm inbox",
  connected: "Connected",
  cancelled: "Cancelled",
};
const registration: Record<string, string> = {
  action_required:
    "Cloudflare needs your input. Review the registration in your Cloudflare account, then check again here.",
  blocked: "Cloudflare has paused this order. Check the billing and registration details in your account.",
  pending: "Cloudflare has the order. Check for a receipt before adding DNS.",
  in_progress: "Cloudflare is registering this domain. Check again after the wait.",
  failed: "Cloudflare declined this order. Check the account and billing record before continuing.",
};
const senders: Record<string, string> = {
  ACTIVE: "Active",
  PAUSED: "Paused",
  DISCONNECTED: "Disconnected",
  ERROR: "Check inbox",
};
const receipts: Record<string, string> = {
  request: "Address requested",
  register: "Purchase authorized",
  check_registration: "Status requested",
  status: "Order checked",
  setup: "Domain setup started",
  dns: "DNS pending",
  authorize: "Address approved",
  provision: "Creation started",
  connected: "Connected paused",
  withdraw: "Approval withdrawn",
  confirm: "Inbox matched",
  reconcile: "Reconnected paused",
  absent: "No inbox found",
};
function stamp(value: string, short = false) {
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(short ? {} : { year: "numeric" as const }),
    hour: "numeric",
    minute: "2-digit",
  });
}
const amount = (cents: number) => "$" + (cents / 100).toFixed(2);
const expires = (value: string | null, now: number) => !!value && Date.parse(value) <= now;
function checkNeeded(row: Entry, now: number) {
  return (
    row.maxCents !== null &&
    row.registrationStatus !== "failed" &&
    (row.registrationStatus !== "succeeded" || !row.registeredUntil || expires(row.registeredUntil, now))
  );
}
function status(row: Entry, now: number) {
  if (row.registrationStatus === "failed") return "Order failed";
  if (checkNeeded(row, now)) {
    if (row.registrationStatus === "action_required" || row.registrationStatus === "blocked")
      return "Action needed";
    return row.registrationStatus === "succeeded" ? "Check expiry" : "Confirm order";
  }
  if (row.state === "approved" && (!row.approvedUntil || expires(row.approvedUntil, now)))
    return "Review again";
  if (row.inbox) return senders[row.inbox] ?? "Check inbox";
  return labels[row.state] ?? "Review";
}

export function Domains({
  rows,
  admin,
  registrar,
  provider,
  q,
  filter,
  queue,
  onQueue,
  selected,
  select,
  act,
  updated,
}: Props) {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const due = rows
      .flatMap((row) => [row.registeredUntil, row.approvedUntil, row.nextCheckAt])
      .map((t) => Date.parse(t ?? ""))
      .filter((t) => t > clock);
    if (!due.length) return;
    const active = rows.find((r) => r.id === selected);
    const remaining = Date.parse(active?.nextCheckAt ?? "") > clock ? 1000 : 2147480000;
    const timer = setTimeout(
      () => setClock(Date.now()),
      Math.max(10, Math.min(remaining, Math.min(...due) - Date.now() + 5)),
    );
    return () => clearTimeout(timer);
  }, [clock, rows, selected]);
  const now = Math.max(clock, Date.parse(updated) || 0);
  return (
    <>
      <div className={ui.summary}>
        <p>
          AgentMail inboxes start paused. They can reply to verified requests. Campaigns need a different
          eligible sender.
        </p>
        <div className={styles.row}>
          {admin && (
            <Link href="/settings?tab=connections">
              {provider ? "AgentMail settings" : "Connect AgentMail"}
            </Link>
          )}
          <Link href="/settings?tab=inboxes">Manage inboxes</Link>
        </div>
      </div>
      <form
        className={filters.search}
        onSubmit={(e) => {
          e.preventDefault();
          filter(String(new FormData(e.currentTarget).get("q") ?? "").trim());
        }}
      >
        <Input
          type="search"
          name="q"
          aria-label="Find an address or domain"
          maxLength={254}
          defaultValue={q}
          placeholder="Find an address or domain"
          pattern={"[A-Za-z0-9@._\\x2D]*"}
          title="Use part of an email address or domain."
        />
        <Button variant="outline" size="sm" type="submit">
          Search
        </Button>
        <select aria-label="Mailbox queue" value={queue} onChange={(e) => onQueue(e.currentTarget.value)}>
          <option value="">All addresses</option>
          <option value="setup">Mailbox setup</option>
          <option value="registration">Check registration</option>
          <option value="dns">DNS setup</option>
          <option value="recovery">Inbox recovery</option>
          <option value="renewal">Expiring within 30 days</option>
        </select>
        {(q || queue) && <Link href="/sales?view=domains">Clear filters</Link>}
      </form>
      <div className={styles.list}>
        {rows.length > 0 && (
          <div className={ui.head} aria-hidden="true">
            <span>Address</span>
            <span>Status</span>
            <span>Updated</span>
          </div>
        )}
        {rows.map((row) => {
          const opened =
            selected === row.id || (!selected && rows.length === 1 && q.toLowerCase() === row.address);
          const panel = "address-" + row.id;
          return (
            <section key={row.id} aria-label={row.address} className={ui.item}>
              <div className={ui.line} data-open={opened}>
                <strong>{row.address}</strong>
                <span className={ui.state} data-stage={row.inbox ?? row.registrationStatus ?? row.state}>
                  {status(row, now)}
                </span>
                <time dateTime={row.updatedAt} title={stamp(row.updatedAt)}>
                  {stamp(row.updatedAt, true)}
                </time>
                <Button
                  size="sm"
                  variant="outline"
                  aria-expanded={opened}
                  aria-controls={panel}
                  aria-label={(opened ? "Close " : "Review ") + row.address}
                  onClick={() => select(opened ? "closed" : row.id)}
                >
                  {opened ? "Close" : "Review"}
                </Button>
              </div>
              {opened && (
                <div className={ui.panel} id={panel}>
                  <Request {...{ row, admin, registrar, provider, act, now }} />
                  {admin && <History row={row} />}
                </div>
              )}
            </section>
          );
        })}
        {!rows.length && (
          <p>
            {q
              ? "No matches. Try a shorter part of the address."
              : queue
                ? "This queue is clear."
                : "No requests yet. Request an address for your team or an agent."}
          </p>
        )}
      </div>
    </>
  );
}

function History({ row }: { row: Entry }) {
  const [open, toggle] = useState(false);
  return (
    <div className={ui.log}>
      <Button size="sm" variant="outline" aria-expanded={open} onClick={() => toggle(!open)}>
        {open ? "Hide history" : "Request history"}
      </Button>
      {open && <Pages row={row} />}
    </div>
  );
}

type Receipt = {
  action: string;
  state: string;
  by: string;
  registrationStatus: string | null;
  maxCents: number | null;
  revision: number;
  createdAt: string;
};
function Pages({ row }: { row: Entry }) {
  const [before, turn] = useState<number | null>(null);
  const qs = new URLSearchParams({ view: "mailbox_history", id: row.id });
  if (before !== null) qs.set("before", String(before));
  const {
    row: page,
    problem,
    refresh,
  } = useSalesRead<{ items: Receipt[]; before: number | null }>(qs.toString(), String(row.revision));
  if (problem)
    return (
      <div role="alert">
        {problem}{" "}
        <Button variant="outline" size="sm" onClick={refresh}>
          Retry
        </Button>
      </div>
    );
  if (!page) return <p role="status">Loading history</p>;
  return (
    <>
      {!page.items.length && <p>No decisions recorded for this request.</p>}
      <ol>
        {page.items.map((r) => (
          <li key={r.revision}>
            <div>
              {receipts[r.action] ?? "Status updated"}
              {r.action === "register" && r.maxCents ? " · " + amount(r.maxCents) : ""}
              {r.action === "status" && r.registrationStatus
                ? " · " + r.registrationStatus.replaceAll("_", " ")
                : ""}
            </div>
            <span>
              {r.by} ·{" "}
              <time dateTime={r.createdAt} title={stamp(r.createdAt)}>
                {stamp(r.createdAt, true)}
              </time>
            </span>
          </li>
        ))}
      </ol>
      <div className={styles.row}>
        {before !== null && (
          <Button variant="outline" size="sm" onClick={() => turn(null)}>
            Latest
          </Button>
        )}
        {page.before !== null && (
          <Button variant="outline" size="sm" onClick={() => turn(page.before)}>
            Older
          </Button>
        )}
      </div>
    </>
  );
}

type RequestProps = Connection & { row: Entry; act: Act; now: number };

function Request({ row, admin, registrar, provider, act, now }: RequestProps) {
  const [dns, save] = useState<MailAction>();
  const { id, state, approvedUntil, inbox } = row;
  const pending = checkNeeded(row, now);
  const failed = row.registrationStatus === "failed";
  const delay = Math.max(0, Math.ceil(((Date.parse(row.nextCheckAt ?? "") || 0) - now) / 1000));
  const linked = state === "connected" && inbox !== "DISCONNECTED";
  const review = state === "provisioning" || inbox === "DISCONNECTED";
  const renewal =
    row.registrationStatus === "succeeded" &&
    row.registeredUntil &&
    !pending &&
    Date.parse(row.registeredUntil) <= now + 30 * 86400_000;
  const approved = state === "approved" && approvedUntil && !expires(approvedUntil, now);
  async function records() {
    const answer = await act("dns", { id }, "");
    save(answer);
  }
  return (
    <div className={ui.main}>
      <p className={ui.context}>
        Requested <time dateTime={row.createdAt}>{stamp(row.createdAt)}</time>
        {row.maxCents !== null && <> · Cloudflare fee {amount(row.maxCents)} USD</>}
      </p>
      {row.registeredUntil && (
        <p>
          {expires(row.registeredUntil, now) ? "Last confirmed through " : "Registered through "}
          {stamp(row.registeredUntil)}.
          {row.autoRenew === null
            ? " Check renewal settings in Cloudflare."
            : row.autoRenew
              ? " Automatic renewal is on."
              : " Automatic renewal is off."}
        </p>
      )}
      {renewal && (
        <div className={ui.renewal}>
          <strong>Renewal due within 30 days</strong>
          {admin ? (
            <>
              <p>Manage your renewal in Cloudflare. Refresh the date here after renewing.</p>
              {registrar ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={delay > 0}
                  onClick={() => void act("registration", { id }, "Registration date refreshed.")}
                >
                  {delay ? "Refresh in " + delay + "s" : "Refresh registration"}
                </Button>
              ) : (
                <p>Restore the original Cloudflare connection to refresh this date.</p>
              )}
            </>
          ) : (
            <p>A workspace admin can check renewal settings in Cloudflare.</p>
          )}
        </div>
      )}
      {!admin ? (
        <p>
          {linked
            ? "View the inbox in settings."
            : "A workspace admin can review this request and authorize setup."}
        </p>
      ) : pending || failed ? (
        <>
          <strong>{row.domain}</strong>
          <p>
            {registration[row.registrationStatus ?? ""] ??
              "Confirm the registration in Cloudflare. Checking status here cannot place another order."}
          </p>
          {!failed &&
            (registrar ? (
              <div className={styles.row}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={delay > 0}
                  onClick={() => void act("registration", { id }, "Registration status updated.")}
                >
                  {delay ? "Check in " + delay + "s" : "Check registration"}
                </Button>
              </div>
            ) : (
              <p>Restore the original Cloudflare connection to check this order.</p>
            ))}
        </>
      ) : linked ? (
        <>
          <strong>
            {inbox === "ACTIVE" ? "Available for verified replies" : "Review the inbox in settings"}
          </strong>
          <p>
            {inbox === "ACTIVE"
              ? "Check today's sending limit, delivery health and recent activity in settings."
              : "Test the connection and review the sender identity, DNS and limits before activation."}
          </p>
          <div className={styles.row}>
            <Link href="/settings?tab=inboxes">Open inbox settings</Link>
          </div>
        </>
      ) : review ? (
        <>
          <strong>Check for an existing inbox</strong>
          <p>
            Match this address to the original AgentMail request. A recovered inbox stays paused. Allow two
            minutes for a new inbox to appear.
          </p>
          <div className={styles.row}>
            {provider ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void act("reconcile_mailbox", { id }, "Inbox status checked.")}
              >
                Check inbox
              </Button>
            ) : (
              <Link href="/settings?tab=connections">Reconnect AgentMail</Link>
            )}
          </div>
        </>
      ) : (
        <>
          {approved ? (
            <>
              <strong>Approved until {stamp(approvedUntil)}</strong>
              <p>
                Authorized agents can create this paused inbox until the approval expires. Provider fees may
                apply.
              </p>
            </>
          ) : state === "dns" ? (
            <>
              <strong>Verify the domain</strong>
              <p>
                Match the records in your DNS provider. Allow time for changes to reach AgentMail before
                verifying again.
              </p>
            </>
          ) : state === "requested" ? (
            <p>
              {registrar
                ? "Use a domain you control or check the cost of a one-year registration."
                : "Use a domain you control. Cloudflare registration is unavailable for this workspace."}
            </p>
          ) : (
            <p>Confirm control of the address to continue with AgentMail.</p>
          )}
          {!provider && (
            <p>
              <Link href="/settings?tab=connections">Connect AgentMail</Link> to verify DNS and create a
              mailbox.
            </p>
          )}
          <Decisions
            key={row.revision + "-" + String(!!approved) + "-" + String(provider)}
            {...{ row, provider, registrar, act, save }}
            approved={!!approved}
            records={records}
          />
          {dns?.records && dns.revision === row.revision && provider && (
            <Dns records={dns.records} verified={!!dns.verified} />
          )}
        </>
      )}
    </div>
  );
}

function Decisions({
  row,
  provider,
  registrar,
  act,
  approved,
  records,
  save,
}: Omit<RequestProps, "admin" | "now"> & {
  approved: boolean;
  records: () => Promise<void>;
  save: (answer?: MailAction) => void;
}) {
  const [confirm, ask] = useState<"domain" | "inbox" | "purchase">();
  const [cents, price] = useState(0);
  const [checked, toggle] = useState(false);
  const { id, domain, state, address } = row;
  const canPrice = registrar && state === "requested" && row.maxCents === null;
  function clear() {
    ask(undefined);
    price(0);
    toggle(false);
  }
  async function quote() {
    const answer = await act("quote", { id }, "");
    if (answer?.domain === domain && answer.cents) {
      price(answer.cents);
      ask("purchase");
    }
  }
  async function proceed() {
    if (!checked) return;
    const choice = confirm;
    clear();
    if (choice === "purchase" && canPrice && cents) {
      await act("buy", { id, domain, cents }, "Check the registration status below.");
    } else if (choice === "domain" && provider) {
      save(await act("approve", { id }, "Domain checked. Review the current status below."));
    } else if (choice === "inbox" && approved && provider) {
      await act("provision", { id }, "Inbox status updated. Review it in settings.");
    }
  }
  if (confirm)
    return (
      <div className={ui.confirm}>
        {confirm === "purchase" ? (
          <>
            <strong>
              Register {domain} for {amount(cents)} USD
            </strong>
            <p>
              Cloudflare bills its connected payment method for one year. The registration fee is
              nonrefundable. Renewal is off.
            </p>
          </>
        ) : confirm === "domain" ? (
          <>
            <strong>Authorize {address}</strong>
            <p>
              Scalar will add or check {domain} in AgentMail. After DNS verification, authorized agents can
              create this paused inbox for 24 hours. Provider fees may apply.
            </p>
          </>
        ) : (
          <>
            <strong>Create {address} in AgentMail</strong>
            <p>Provider fees may apply. You control activation in inbox settings.</p>
          </>
        )}
        <div className={ui.check}>
          <Checkbox
            ids={{ hiddenInput: "confirm-" + id, label: "prompt-" + id }}
            aria-labelledby={"prompt-" + id}
            checked={checked}
            onCheckedChange={(e) => toggle(e.checked === true)}
          />
          <label id={"prompt-" + id} htmlFor={"confirm-" + id}>
            {confirm === "purchase"
              ? "I approve this one-year charge to Cloudflare."
              : confirm === "domain"
                ? "I control this domain and authorize this address."
                : "I approve creating this paused inbox."}
          </label>
        </div>
        <div className={styles.row}>
          <Button
            size="sm"
            variant="outline"
            className={styles.primary}
            disabled={!checked}
            onClick={() => void proceed()}
          >
            {confirm === "purchase"
              ? "Buy for " + amount(cents)
              : confirm === "domain"
                ? "Verify and authorize"
                : "Create paused inbox"}
          </Button>
          <Button size="sm" variant="outline" onClick={clear}>
            Cancel
          </Button>
        </div>
      </div>
    );
  return (
    <div className={styles.row}>
      {provider &&
        (approved ? (
          <Button size="sm" variant="outline" onClick={() => ask("inbox")}>
            Create inbox
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={() => ask("domain")}>
            {state === "dns" ? "Verify DNS" : state === "approved" ? "Review approval" : "Use owned domain"}
          </Button>
        ))}
      {canPrice && (
        <Button size="sm" variant="outline" onClick={() => void quote()}>
          Get Cloudflare price
        </Button>
      )}
      {provider && (state === "approved" || state === "dns") && (
        <Button size="sm" variant="outline" onClick={() => void records()}>
          View DNS records
        </Button>
      )}
      {state === "approved" && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void act("withdraw_mailbox", { id }, "Approval withdrawn.")}
        >
          Withdraw approval
        </Button>
      )}
    </div>
  );
}

function Dns({ records, verified }: { records: RecordSet; verified: boolean }) {
  const [copied, setCopied] = useState("");
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label + " copied.");
      playIconSound(Copy);
    } catch {
      setCopied("Select the text to copy it manually.");
    }
  }
  return (
    <div className={ui.dns}>
      <strong>{verified ? "DNS verified" : "DNS records"}</strong>
      {!records.length && <p>No records returned. Check this domain in AgentMail.</p>}
      {records.length > 0 && !verified && (
        <p>Check for conflicts first. Changing an existing MX record can interrupt incoming mail.</p>
      )}
      {records.map((item, i) => (
        <div key={i} className={ui.record}>
          <div className={styles.row}>
            <strong>{item.type}</strong>
            <span>{item.status.toLowerCase()}</span>
            {item.priority !== undefined && <span>Priority {item.priority}</span>}
          </div>
          {(["name", "value"] as const).map((field) => (
            <div key={field}>
              <span>{field === "name" ? "Name" : "Value"}</span>
              <code>{item[field]}</code>
              <Button
                size="sm"
                variant="outline"
                aria-label={"Copy " + item.type + " " + field + " " + (i + 1)}
                onClick={() => void copy(item[field], item.type + " " + field)}
              >
                Copy
              </Button>
            </div>
          ))}
        </div>
      ))}
      <span role="status">{copied}</span>
    </div>
  );
}
