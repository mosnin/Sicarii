"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useWorkspaceMarker } from "@/components/dashboard/account-controls";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Clipboard, ClipboardTrigger, ClipboardIndicator } from "@/components/ui/clipboard";
import { SlidingTabs } from "@/components/ui/sliding-tabs";
import { decimal, micros, usd } from "@/lib/sales/amount";
import styles from "./sales.module.css";
import ui from "./research.module.css";

type Policy = {
  revision: number;
  dailyMicros: number | null;
  agentDailyMicros: number;
  maxCallMicros: number;
};
export type Balance = {
  policy?: Policy;
  from: string;
  agentRemaining: number;
  remaining: number | null;
  spent: number;
  held: number;
  agentHeld: number;
  agentSpent: number;
  unresolved: number;
};
type Row = {
  id: string;
  state: string;
  operation: string;
  delegated: boolean;
  costMicros: number | null;
  ceilingMicros: number;
  createdAt: string;
  receiptId: string | null;
  startReceiptId: string | null;
  remoteTaskId: string | null;
  policyVersion: number;
  purgeAt: string | null;
  reason: string | null;
  _count: { imports: number };
};
type Match = { name: string; email?: string; title: string; domain: string };
export type Reply = {
  error?: string;
  operationId?: string;
  receipt?: { id?: string; costMicros?: number };
  reviewUntil?: string | null;
  replayed?: boolean;
  people?: Match[];
  outputUnavailable?: boolean;
  contactId?: string;
  imports?: { contactId: string; position: number }[];
  unavailable?: { position: number; reason: string }[];
};
type Act = (action: string, data: object, message: string) => Promise<Reply | undefined>;
type HistoryPage = { items: Row[]; next: string | null };
type Filter = "all" | "pending" | "matches";
const currencyPattern = "([0-9]{1,4})?([.][0-9]{1,6})?";
const fmt = (stamp: string) =>
  new Date(stamp).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const states: Record<string, string> = {
  reserved: "Reserved",
  settled: "Settled",
  uncertain: "Check charge",
  released: "Released",
  running: "Running",
};
const methods: Record<string, string> = {
  "treg.people.search": "Find people",
  "treg.people.enrich": "Enrich person",
  catalog_call: "Catalog",
  research_start: "Research task",
  research_web: "Web search",
};
function fields(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  return (name: string) => String(data.get(name) ?? "").trim();
}

function Reference({ label, id }: { label: string; id: string }) {
  return (
    <div className={ui.reference}>
      <span>{label}</span>
      <Clipboard value={id}>
        <code>{id}</code>
        <ClipboardTrigger type="button" aria-label={"Copy " + label.toLowerCase()}>
          <ClipboardIndicator copied="Copied">Copy</ClipboardIndicator>
        </ClipboardTrigger>
      </Clipboard>
    </div>
  );
}
function Limits({ policy, act, close }: { policy: Policy; act: Act; close: () => void }) {
  // Freeze the starting revision for this edit. A live refresh cannot silently
  // raise a newly lowered limit when two admins have the editor open.
  const [initial] = useState(policy);
  const [unlimited, unlimit] = useState(initial.dailyMicros === null);
  const [error, setError] = useState("");
  const changed = policy.revision !== initial.revision;
  function save(event: FormEvent<HTMLFormElement>) {
    const read = fields(event);
    const daily = micros(read("daily")),
      agent = micros(read("agent")),
      single = micros(read("single"), 250000);
    if ((!unlimited && daily === null) || agent === null || !single)
      return setError(
        "Use amounts up to $2,000 per day and $0.25 per request. Enter up to six decimal places.",
      );
    if (!unlimited && daily !== null && agent > daily)
      return setError("Agent spending is part of the workspace limit. Reduce the agent share first.");
    setError("");
    void act(
      "limits",
      {
        revision: initial.revision,
        dailyMicros: unlimited ? null : daily,
        agentDailyMicros: agent,
        maxCallMicros: single,
      },
      "Research limits saved.",
    ).then((r) => {
      if (r) close();
    });
  }
  return (
    <form className={styles.form} onSubmit={save} onInput={() => setError("")}>
      <p>
        Set daily limits in USD. A zero blocks new requests. Admetos also checks the wallet and each agent’s
        authority. Existing holds stay reserved.
      </p>
      <label>
        Workspace per day
        <Input
          name="daily"
          placeholder={unlimited ? "Wallet only" : "0.00"}
          disabled={unlimited}
          required={!unlimited}
          pattern={currencyPattern}
          inputMode="decimal"
          defaultValue={initial.dailyMicros === null ? "" : decimal(initial.dailyMicros)}
        />
      </label>
      <label>
        Shared by agents per day
        <Input
          name="agent"
          required
          inputMode="decimal"
          pattern={currencyPattern}
          defaultValue={decimal(initial.agentDailyMicros)}
        />
      </label>
      <label>
        Maximum per request
        <Input
          name="single"
          required
          inputMode="decimal"
          pattern={currencyPattern}
          defaultValue={decimal(initial.maxCallMicros)}
        />
      </label>
      <div className={ui.actions}>
        <label className={ui.check}>
          <Switch
            checked={unlimited}
            onCheckedChange={unlimit}
            aria-label="Use only the Admetos workspace limit"
          />
          Use Admetos for the workspace limit
        </label>
        <Button variant="outline" size="sm" type="button" onClick={close}>
          Cancel
        </Button>
        <Button className={styles.primary} variant="outline" size="sm" disabled={changed}>
          Save limits
        </Button>
      </div>
      {(changed || error) && (
        <p role="alert">
          {changed ? "Another admin changed the limits. Close and reopen to review their changes." : error}
        </p>
      )}
    </form>
  );
}
function Lookup({
  act,
  policy,
  available,
  cache,
  remaining,
  onResult,
}: {
  act: Act;
  policy: Policy;
  available: boolean;
  cache: boolean;
  remaining: number | null;
  onResult: (r: Reply) => void;
}) {
  const [mode, setMode] = useState("source");
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const key = useRef<string>("");
  const max = Math.min(policy.maxCallMicros, remaining ?? 250000);
  const [price, setPrice] = useState(decimal(Math.min(10000, max)));
  const ceiling = micros(price, 250000);
  const invalid = !ceiling || ceiling > max;
  const [loading, setLoading] = useState(false);
  async function run(event: FormEvent<HTMLFormElement>) {
    const read = fields(event);
    if (invalid) return setError("Choose a positive amount within the available limit.");
    if (mode === "enrich" && !read("name").includes(" "))
      return setError("Enter the full name and current employer.");
    if (fresh && !key.current) key.current = crypto.randomUUID();
    setError("");
    setLoading(true);
    try {
      const r = await act(
        "prospects",
        {
          mode,
          domain: read("domain"),
          maxCostMicros: ceiling,
          ...(mode === "source" ? { title: read("title") } : { fullName: read("name") }),
          ...(fresh ? { requestKey: key.current } : {}),
        },
        "Research checked. No contacts saved.",
      );
      if (!r) return;
      onResult(r);
      setFresh(false);
      key.current = "";
    } finally {
      setLoading(false);
    }
  }
  return (
    <form className={styles.form} onSubmit={run} onInput={() => setError("")}>
      <h2>Research with Treg</h2>
      {!available ? (
        <p>Research is offline. Connect Admetos Research to this Scalar deployment to authorize lookups.</p>
      ) : (
        <>
          <label>
            Task
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="source">Find people</option>
              <option value="enrich">Enrich a person</option>
            </select>
          </label>
          <label>
            Company domain
            <Input required name="domain" maxLength={253} placeholder="example.com" autoCapitalize="none" />
          </label>
          {mode === "source" ? (
            <label key="role">
              Job title
              <Input name="title" required maxLength={100} placeholder="Head of operations" />
            </label>
          ) : (
            <label key="name">
              Full name
              <Input name="name" required maxLength={120} placeholder="First and last name" />
            </label>
          )}
          <label>
            Maximum charge (USD)
            <Input
              required
              name="ceiling"
              pattern={currencyPattern}
              inputMode="decimal"
              value={price}
              aria-invalid={invalid}
              aria-describedby="quote-note"
              onChange={(e) => setPrice(e.target.value)}
            />
          </label>
          <Button
            className={styles.primary}
            variant="outline"
            size="sm"
            disabled={loading || max === 0 || invalid}
          >
            {loading ? "Checking..." : "Authorize lookup"}
          </Button>
          <p id="quote-note" className={ui.note}>
            {max === 0
              ? "No workspace allowance left."
              : invalid
                ? "Enter $0.000001 to " + usd(max) + " for this lookup."
                : "Admetos checks up to " + usd(ceiling) + " before calling Treg."}{" "}
            {cache
              ? "Review matched fields here for six hours."
              : "Matches are shown once. Encrypted review is off."}
          </p>
          <div className={ui.actions}>
            <label className={ui.check}>
              <Switch
                aria-label="Authorize a new charge for a repeated search"
                checked={fresh}
                onCheckedChange={(v) => {
                  setFresh(v);
                  key.current = "";
                }}
              />
              New paid lookup
            </label>
            <span>
              {fresh
                ? "This can charge the wallet again, even for a repeat search."
                : "Identical requests reuse today’s receipt until midnight UTC."}
            </span>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
function Matches({ data, act, close }: { data: Reply; act: Act; close: () => void }) {
  const [confirm, ask] = useState<number>();
  const [saved, store] = useState<Record<number, string>>(() =>
    Object.fromEntries((data.imports ?? []).map((i) => [i.position, i.contactId])),
  );
  const id = data.operationId;
  const expiry = data.reviewUntil ? new Date(data.reviewUntil).getTime() : 0;
  const [clock, tick] = useState(() => Date.now());
  useEffect(() => {
    if (!expiry) return;
    const timer = setTimeout(() => tick(Date.now()), Math.max(1, expiry - Date.now() + 5));
    return () => clearTimeout(timer);
  }, [expiry]);
  const expired = expiry > 0 && clock >= expiry;
  return (
    <section className={ui.review} aria-labelledby="match-header">
      <div className={styles.bar}>
        <h2 id="match-header">{data.replayed ? "Previous lookup" : "Lookup result"}</h2>
        <span className={styles.meta}>
          {typeof data.receipt?.costMicros === "number" ? usd(data.receipt.costMicros) + " charged" : ""}
        </span>
        <Button size="sm" variant="outline" onClick={close}>
          Close
        </Button>
      </div>
      {data.receipt?.id && <Reference label="Receipt" id={data.receipt.id} />}
      {expired || data.outputUnavailable ? (
        <p>Review has expired or was unavailable. The receipt is still on file.</p>
      ) : !data.people?.length ? (
        <p>No verified matches. Check the name and company domain.</p>
      ) : (
        <>
          <p>
            Check the full name and employer. Saving a contact does not authorize outreach.
            {expiry ? " Review closes " + fmt(data.reviewUntil!) + "." : ""}
          </p>
          <div className={styles.list}>
            {data.people.map((person, position) => (
              <div className={styles.item} key={position}>
                <div>
                  <strong>{person.name}</strong>
                  <p>{[person.title, person.domain].filter(Boolean).join(" · ")}</p>
                </div>
                <div>{person.email ?? "No verified work address"}</div>
                {data.unavailable?.some((u) => u.position === position) ? (
                  <span className={styles.meta}>
                    {data.unavailable.find((u) => u.position === position)?.reason}
                  </span>
                ) : saved[position] ? (
                  <Link className={ui.contact} href={"/crm/" + encodeURIComponent(saved[position])}>
                    View contact
                  </Link>
                ) : !expiry || !id || !person.email || !person.name.trim().includes(" ") ? (
                  <span className={styles.meta}>Review only</span>
                ) : confirm !== position ? (
                  <Button size="sm" variant="outline" onClick={() => ask(position)}>
                    Add to People
                  </Button>
                ) : (
                  <div className={styles.row}>
                    <p>
                      Confirm {person.name} works at {person.domain}.
                    </p>
                    <Button variant="outline" size="sm" onClick={() => ask(undefined)}>
                      Cancel
                    </Button>
                    <Button
                      variant="outline"
                      className={styles.primary}
                      size="sm"
                      onClick={() => {
                        void act(
                          "accept",
                          { id, position, confirmed: true },
                          "Contact saved. No enrollment or email sent.",
                        ).then((r) => {
                          const contactId = r?.contactId;
                          if (contactId) {
                            store((current) => ({ ...current, [position]: contactId }));
                            ask(undefined);
                          }
                        });
                      }}
                    >
                      Confirm and save
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function Settlement({ row, act, close }: { row: Row; act: Act; close: () => void }) {
  const [error, setError] = useState("");
  const reconcile = (event: FormEvent<HTMLFormElement>) => {
    const read = fields(event);
    if (!read("confirm")) return setError("Confirm that you verified the amount.");
    const costMicros = micros(read("amount"), row.ceilingMicros);
    if (costMicros === null)
      return setError(
        "Use the confirmed charge up to " + usd(row.ceilingMicros) + ". Escalate larger charges in Admetos.",
      );
    setError("");
    void act(
      "reconcile",
      { id: row.id, costMicros, evidence: read("evidence"), confirmed: true },
      "Charge reconciled.",
    ).then((r) => {
      if (r) close();
    });
  };
  return (
    <form className={styles.form} onSubmit={reconcile} onInput={() => setError("")}>
      <p>
        Check the Admetos wallet first. Recording a confirmed charge updates this local allowance only. Enter
        zero only if Admetos confirms there was no charge.
      </p>
      <label>
        Confirmed charge (USD)
        <Input name="amount" inputMode="decimal" required pattern={currencyPattern} />
      </label>
      <label>
        Admetos receipt or case ID
        <Input
          name="evidence"
          required
          pattern="[A-Za-z][A-Za-z0-9_.:\-]{5,127}"
          maxLength={128}
          autoComplete="off"
        />
      </label>
      <div className={ui.actions}>
        <div className={ui.check}>
          <Checkbox
            name="confirm"
            value="yes"
            required
            aria-label="I verified this amount against Admetos."
          />
          I verified this amount against Admetos.
        </div>
        <Button variant="outline" size="sm">
          Record charge
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function History({
  act,
  updated,
  openResult,
}: {
  act: Act;
  updated: string;
  openResult: (r: Reply) => void;
}) {
  const marker = useWorkspaceMarker();
  const [filter, select] = useState<Filter>("all");
  const [pages, navigate] = useState<string[]>([]);
  const [content, show] = useState<{ key: string; page: HistoryPage }>();
  const [expanded, expand] = useState("");
  const [error, report] = useState("");
  const [loading, start] = useState("");
  const [retry, rerun] = useState(0);
  const transport = useRef<AbortController | null>(null);
  const cursor = pages.at(-1);
  const key = filter + "/" + (cursor ?? "");
  const data = content?.key === key ? content.page : null;
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ view: "history", state: filter, ...(cursor ? { cursor } : {}) });
    fetch("/api/sales?" + query, {
      headers: marker ? { "x-scalar-view": marker } : {},
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        const value = await res.json();
        if (!res.ok) throw new Error(value.error ?? "History unavailable.");
        if (!controller.signal.aborted) {
          show({ key, page: value });
          report((old) => (old.startsWith("History") ? "" : old));
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) report("History unavailable. " + e.message);
      });
    return () => controller.abort();
  }, [filter, cursor, key, updated, retry, marker]);
  useEffect(() => () => transport.current?.abort(), []);
  async function review(id: string) {
    transport.current?.abort();
    const controller = new AbortController();
    transport.current = controller;
    start(id);
    report("");
    try {
      const res = await fetch("/api/sales?view=matches&id=" + encodeURIComponent(id), {
        headers: marker ? { "x-scalar-view": marker } : {},
        signal: controller.signal,
        cache: "no-store",
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error ?? "Review unavailable.");
      if (!controller.signal.aborted) openResult(result);
    } catch (e) {
      if (!controller.signal.aborted) report((e as Error).message);
    } finally {
      if (!controller.signal.aborted) start("");
    }
  }
  function move(next: string[]) {
    transport.current?.abort();
    start("");
    report("");
    expand("");
    navigate(next);
  }
  const now = new Date(updated).getTime();
  return (
    <section aria-labelledby="history-header">
      <div className={styles.bar}>
        <h2 id="history-header">Request history</h2>
        <SlidingTabs<Filter>
          label="History filter"
          className={ui.filter}
          value={filter}
          onChange={(v) => {
            select(v);
            move([]);
          }}
          options={[
            { value: "all", label: "All" },
            { value: "pending", label: "Open holds" },
            { value: "matches", label: "Reviewable" },
          ]}
        />
      </div>
      {error && (
        <div className={styles.row}>
          <p role="alert">{error}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              report("");
              rerun((v) => v + 1);
            }}
          >
            Retry
          </Button>
        </div>
      )}
      <div className={ui.scroller}>
        <table className={ui.table} aria-label="Research requests, most recent first">
          <thead>
            <tr>
              <th scope="col">Request</th>
              <th scope="col">Time</th>
              <th scope="col">State</th>
              <th scope="col">Limit, USD</th>
              <th scope="col">Cost, USD</th>
            </tr>
          </thead>
          {!data ? (
            <tbody>
              <tr>
                <td colSpan={5}>{error ? "Unable to load this page." : "Loading requests..."}</td>
              </tr>
            </tbody>
          ) : !data.items.length ? (
            <tbody>
              <tr>
                <td colSpan={5}>
                  {filter === "pending"
                    ? "No open holds."
                    : filter === "matches"
                      ? "No active reviews."
                      : "No research requests yet."}
                </td>
              </tr>
            </tbody>
          ) : (
            data.items.map((row) => {
              const open = expanded === row.id;
              const age = now - new Date(row.createdAt).getTime();
              const canSettle =
                row.state === "uncertain" ||
                (row.state === "reserved" && age >= 120000) ||
                (row.state === "running" && age >= 86400000);
              const canReview = row.purgeAt && new Date(row.purgeAt).getTime() > now;
              return (
                <tbody key={row.id}>
                  <tr className={ui.request} data-open={open}>
                    <th scope="row">
                      <Button
                        size="sm"
                        variant="ghost"
                        type="button"
                        aria-expanded={open}
                        aria-controls={open ? "operation-" + row.id : undefined}
                        onClick={() => expand(open ? "" : row.id)}
                      >
                        {methods[row.operation] ?? "Research"}
                      </Button>
                      <span>
                        {row.delegated ? "Agent" : "Person"}
                        {row._count.imports > 0
                          ? " · " + row._count.imports + " saved"
                          : canReview
                            ? " · Reviewable"
                            : ""}
                      </span>
                    </th>
                    <td>
                      <time dateTime={row.createdAt}>{fmt(row.createdAt)}</time>
                    </td>
                    <td data-state={row.state}>{states[row.state] ?? row.state}</td>
                    <td>{decimal(row.ceilingMicros, true)}</td>
                    <td>
                      {row.costMicros !== null
                        ? decimal(row.costMicros, true)
                        : row.state === "released"
                          ? "0.000000"
                          : "Pending"}
                    </td>
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={5} id={"operation-" + row.id} className={ui.detail}>
                        <div className={styles.row}>
                          <strong>{methods[row.operation] ?? "Research"}</strong>
                          <span className={styles.meta}>
                            Limit {usd(row.ceilingMicros)} · Policy {row.policyVersion} · {fmt(row.createdAt)}
                          </span>
                          {canReview && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={!!loading}
                              onClick={() => void review(row.id)}
                            >
                              {loading === row.id ? "Opening..." : "Review matches"}
                            </Button>
                          )}
                        </div>
                        <Reference label="Operation" id={row.id} />
                        {row.startReceiptId && row.startReceiptId !== row.receiptId && (
                          <Reference label="Initial receipt" id={row.startReceiptId} />
                        )}
                        {row.receiptId && <Reference label="Receipt" id={row.receiptId} />}
                        {row.remoteTaskId && <Reference label="Task" id={row.remoteTaskId} />}
                        {row.reason && <p>Reason · {row.reason.replaceAll("_", " ")}</p>}
                        {row.state === "running" && !canSettle && (
                          <p>Awaiting the final receipt from Admetos. The full amount stays on hold.</p>
                        )}
                        {canSettle && <Settlement row={row} act={act} close={() => expand("")} />}
                      </td>
                    </tr>
                  )}
                </tbody>
              );
            })
          )}
        </table>
      </div>
      {!!(pages.length || data?.next) && (
        <div className={ui.paging}>
          <span aria-live="polite">Page {pages.length + 1}</span>
          <Button
            size="sm"
            variant="outline"
            disabled={!pages.length}
            onClick={() => move(pages.slice(0, -1))}
          >
            Newer
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!data?.next}
            onClick={() => {
              if (data?.next) move([...pages, data.next]);
            }}
          >
            Older
          </Button>
        </div>
      )}
    </section>
  );
}

export function ResearchControls({
  admin,
  balance,
  updated,
  act,
  cache,
  available,
}: {
  admin: boolean;
  balance: Balance;
  updated: string;
  act: Act;
  cache: boolean;
  available: boolean;
}) {
  const params = useSearchParams();
  const [limits, edit] = useState(params.get("edit") === "limits");
  const [result, display] = useState<Reply>();
  const review = useRef<HTMLDivElement>(null);
  function show(data: Reply) {
    display(data);
    requestAnimationFrame(() => review.current?.focus());
  }
  if (!admin || !balance.policy)
    return (
      <div className={ui.readOnly}>
        <h2>Research with Treg</h2>
        <p>
          An admin can authorize research and review results. Agents share {usd(balance.agentRemaining)} of
          remaining research allowance for today.
        </p>
        <Link href="/sales">Open project tasks</Link>
      </div>
    );
  return (
    <>
      <div className={styles.bar}>
        <h2>Research budget</h2>
        <span className={styles.meta}>Resets at 00:00 UTC</span>
        <Button variant="outline" size="sm" aria-expanded={limits} onClick={() => edit(!limits)}>
          {limits ? "Close limits" : "Edit limits"}
        </Button>
      </div>
      <dl className={ui.totals}>
        <div>
          <dt>Spent today</dt>
          <dd>{usd(balance.spent)}</dd>
        </div>
        <div>
          <dt>On hold · {balance.unresolved}</dt>
          <dd>{usd(balance.held)}</dd>
        </div>
        <div>
          <dt>Workspace remaining</dt>
          <dd>{balance.remaining === null ? "Wallet limit" : usd(balance.remaining)}</dd>
        </div>
        <div>
          <dt>Agent allowance</dt>
          <dd>{balance.policy.agentDailyMicros === 0 ? "Off" : usd(balance.agentRemaining)}</dd>
        </div>
        <div>
          <dt>Per request</dt>
          <dd>{usd(balance.policy.maxCallMicros)}</dd>
        </div>
      </dl>
      {limits && <Limits policy={balance.policy} act={act} close={() => edit(false)} />}
      <Lookup
        act={act}
        policy={balance.policy}
        available={available}
        cache={cache}
        remaining={balance.remaining}
        onResult={show}
      />
      <div ref={review} tabIndex={-1} className={ui.focus}>
        {result && (
          <Matches
            key={result.operationId ?? "review"}
            data={result}
            act={act}
            close={() => display(undefined)}
          />
        )}
      </div>
      <History act={act} updated={updated} openResult={show} />
    </>
  );
}
