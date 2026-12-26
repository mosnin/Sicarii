"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, useRef, type FormEvent } from "react";
import { playIconSound } from "@/lib/sounds";
import { Briefcase } from "@/components/jiggicons";
import styles from "./sales.module.css";

type Project = { id: string; name: string; paused: boolean; slots: number; _count: { tasks: number } };
type Task = {
  id: string;
  title: string;
  kind: string;
  state: string;
  mine: boolean;
  revision: number;
  result?: string;
  leaseUntil?: string;
};
type Entry = { id: string; address: string; domain: string; state: string };
type Snapshot = {
  admin: boolean;
  projects?: Project[];
  project?: Project;
  counts?: Record<string, number>;
  tasks?: Task[];
  next?: string;
  domains?: Entry[];
  sources?: { id: string; statement: string; url: string; expiresAt: string }[];
};
type Quote = { domain: string; cents: number };
type Result = {
  error?: string;
  state?: string;
  id?: string;
  people?: { name: string; email?: string; title: string; domain: string }[];
  receipt?: { id?: string };
  records?: { type: string; name: string; value: string }[];
  tasks?: Task[];
  cents?: number;
  domain?: string;
};
const tabs = [
  ["projects", "Projects"],
  ["research", "Research"],
  ["sources", "Knowledge"],
  ["domains", "Domains"],
];
const labels: Record<string, string> = {
  ready: "Ready",
  leased: "In progress",
  held: "Needs review",
  done: "Done",
};
const states = Object.keys(labels);
const key = () => crypto.randomUUID();
const date = (s: string) =>
  new Date(s).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const field = (form: FormData, id: string) => String(form.get(id) ?? "").trim();
function formData(e: FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return new FormData(e.currentTarget);
}
const studio = "/sales";
const link = (params: Record<string, string>) => studio + "?" + new URLSearchParams(params).toString();

export function SalesDesk({ preferenceKey, stream }: { preferenceKey: string; stream: boolean }) {
  const search = useSearchParams();
  const view = tabs.find(([id]) => id === search.get("view"))?.[0] ?? "projects";
  const projectId = search.get("projectId") ?? "";
  const state = search.get("state") ?? "";
  const cursor = search.get("cursor") ?? "";
  const query: Record<string, string> =
    view !== "projects"
      ? { view }
      : { ...(projectId ? { projectId } : {}), ...(state ? { state } : {}), ...(cursor ? { cursor } : {}) };
  return (
    <Desk
      key={JSON.stringify(query)}
      {...{ projectId, state, view, cursor, preferenceKey, stream }}
      query={new URLSearchParams(query).toString()}
    />
  );
}

function Desk({
  view,
  projectId,
  state,
  cursor,
  query,
  preferenceKey,
  stream,
}: {
  view: string;
  projectId: string;
  state: string;
  cursor: string;
  query: string;
  preferenceKey: string;
  stream: boolean;
}) {
  const [snap, setSnap] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState("");
  const [reply, setReply] = useState<Result>();
  const [quote, setQuote] = useState<Quote & { id: string }>();
  const [version, setVersion] = useState(0);
  const [dense, setDense] = useState(false);
  const [alerts, setAlerts] = useState(true);
  const [mode, setMode] = useState("source");
  const [last, setLast] = useState("");
  const [now, setNow] = useState(0);
  const requestKey = useRef("");
  const previous = useRef<number | undefined>(undefined);
  const lock = useRef(false);

  useEffect(() => {
    let alive = true;
    let pending = false;
    const controller = new AbortController();
    let feed: EventSource | undefined;
    function visibility() {
      if (document.hidden) {
        feed?.close();
        feed = undefined;
        return;
      }
      if (stream && view === "projects" && !feed) {
        feed = new EventSource("/api/sales/stream");
        feed.onmessage = () => void refresh();
      }
      void refresh();
    }
    let ticks = 0;
    const timer = setInterval(
      () => {
        if (!document.hidden && (feed?.readyState !== 1 || ++ticks % 5 === 0)) void refresh();
      },
      projectId ? 6000 : 20000,
    );
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(preferenceKey) : null;
    if (channel)
      channel.onmessage = () => {
        if (!document.hidden) void refresh();
      };
    async function refresh() {
      if (pending || lock.current || !alive) return;
      pending = true;
      try {
        const res = await fetch("/api/sales?" + query, { cache: "no-store", signal: controller.signal });
        const value = await res.json();
        if (!res.ok) throw new Error(value.error ?? "Sign in again to refresh.");
        if (!alive) return;
        const count = value.counts?.held ?? 0;
        if (previous.current !== undefined && count > previous.current && alerts)
          setNotice("New work needs review.");
        previous.current = count;
        setSnap(value);
        setNow(Date.now());
        setLast(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
        setProblem((p) => (p.startsWith("Refresh failed") ? "" : p));
      } catch (e) {
        if (alive) setProblem("Refresh failed. " + (e as Error).message);
      } finally {
        pending = false;
      }
    }
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      alive = false;
      feed?.close();
      channel?.close();
      clearInterval(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [query, projectId, version, alerts, preferenceKey, stream, view]);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDense(localStorage.getItem(preferenceKey + ":density") === "compact");
      setAlerts(localStorage.getItem(preferenceKey + ":alerts") !== "off");
    }, 0);
    return () => clearTimeout(timer);
  }, [preferenceKey]);

  async function act(action: string, data: object, message: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    setProblem("");
    setReply(undefined);
    try {
      const res = await fetch("/api/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, data }),
      });
      const result: Result = await res.json();
      if (!res.ok) throw new Error(result.error ?? "Action failed.");
      if (action === "quote" && result.domain && result.cents)
        setQuote({ id: (data as { id: string }).id, domain: result.domain, cents: result.cents });
      else setQuote(undefined);
      setReply(result);
      setNotice(
        action === "claim" && !result.tasks?.length ? "No work available. Check the slot limit." : message,
      );
      setEdit("");
      setOpen(false);
      requestKey.current = "";
      if (action !== "quote" && action !== "prospects") {
        if (typeof BroadcastChannel === "function") {
          const channel = new BroadcastChannel(preferenceKey);
          channel.postMessage("changed");
          channel.close();
        }
        if (action !== "claim" || result.tasks?.length) playIconSound(Briefcase);
      }
      return result;
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
      setVersion((v) => v + 1);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    const form = e.currentTarget;
    const f = formData(e);
    const value = (k: string) => field(f, k);
    if (!requestKey.current) requestKey.current = key();
    const request = requestKey.current;
    if (view === "research") {
      void act(
        "prospects",
        {
          mode,
          domain: value("domain"),
          ...(mode === "source" ? { title: value("title") } : { fullName: value("fullName") }),
          maxCostMicros: Number(value("ceiling")),
        },
        "Research complete. No contacts saved.",
      );
    } else if (view === "sources")
      void act(
        "publish",
        { url: value("url"), statement: value("statement"), days: Number(value("days")) },
        "Fact approved.",
      );
    else if (view === "domains")
      void act(
        "request",
        { username: value("username"), domain: value("domain") },
        "Address submitted for review.",
      );
    else if (!projectId)
      void act("create", { key: request, name: value("name"), slots: Number(value("slots")) }, "Project created.");
    else
      void act(
        "batch",
        {
          projectId,
          tasks: value("titles")
            .split("\n")
            .filter((t) => t.trim())
            .map((title, i) => ({ title, kind: value("kind"), key: request + "-" + i })),
        },
        "Tasks queued.",
      ).then((r) => {
        if (r) form.reset();
      });
  }
  const p = snap?.project;
  const total = Object.values(snap?.counts ?? {}).reduce((a, b) => a + b, 0);
  const next = snap?.next;
  const base = { ...(projectId ? { projectId } : {}), ...(state ? { state } : {}) };
  const label =
    view === "sources" ? "Approve fact" : view === "domains" ? "Request address" : p ? "Add tasks" : "New project";
  return (
    <div className={styles.desk} data-density={dense ? "compact" : "standard"}>
      <div className={styles.row}>
        <h1>
          {view === "projects" ? (projectId ? "Project tasks" : "Projects") : tabs.find((t) => t[0] === view)?.[1]}
        </h1>
        <span className={styles.meta}>{last ? "Updated " + last : "Connecting"}</span>
        <Button variant="outline" size="sm" onClick={() => setVersion((v) => v + 1)}>
          Refresh
        </Button>
        <details className={styles.preferences}>
          <summary>View</summary>
          <div>
            <label>
              <Switch
                aria-label="Compact rows"
                checked={dense}
                onCheckedChange={(on) => {
                  setDense(on);
                  localStorage.setItem(preferenceKey + ":density", on ? "compact" : "standard");
                }}
              />
              Compact rows
            </label>
            <label>
              <Switch
                aria-label="Review alerts"
                checked={alerts}
                onCheckedChange={(on) => {
                  setAlerts(on);
                  localStorage.setItem(preferenceKey + ":alerts", on ? "on" : "off");
                }}
              />
              Review alerts
            </label>
            <Link href="/settings">Manage sounds</Link>
          </div>
        </details>
      </div>
      <nav aria-label="Sales desk">
        {tabs.map(([id, name]) => (
          <Link
            key={id}
            href={id === "projects" ? studio : link({ view: id })}
            aria-current={view === id ? "page" : undefined}
          >
            {name}
          </Link>
        ))}
        <Link href="/numbers">Outcomes</Link>
      </nav>
      {!!problem && <p role="alert">{problem}</p>}
      <div role="status" aria-live="polite">
        {notice && (
          <div className={styles.notice}>
            {notice}
            <Button variant="outline" size="sm" aria-label="Dismiss notification" onClick={() => setNotice("")}>
              Dismiss
            </Button>
          </div>
        )}
      </div>
      {snap && (
        <fieldset disabled={busy}>
          {view !== "research" && (
            <div className={styles.bar}>
              <h2>
                {p?.name ??
                  (view === "projects"
                    ? "All projects"
                    : view === "sources"
                      ? "Approved facts"
                      : "Sending domains")}
              </h2>
              {p && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void act("claim", { projectId, count: 1 }, "Task assigned to you.")}
                  disabled={
                    p.paused ||
                    !snap.counts?.ready ||
                    ((snap.counts.leased ?? 0) >= p.slots &&
                      !snap.tasks?.some((t) => t.leaseUntil && Date.parse(t.leaseUntil) < now))
                  }
                >
                  Claim next
                </Button>
              )}
              {(view !== "sources" || snap.admin) && (
                <Button variant="outline" size="sm" className={styles.primary} onClick={() => setOpen((o) => !o)}>
                  {open ? "Cancel" : label}
                </Button>
              )}
            </div>
          )}
          {(open || view === "research") && (
            <form className={styles.form} onSubmit={submit}>
              {view === "research" ? (
                <>
                  <h2>Research with Treg</h2>
                  <p>
                    Review people by company domain. Admetos applies the wallet limit per request. Only exact
                    domain matches appear here.
                  </p>
                  <label>
                    Task
                    <select
                      value={mode}
                      onChange={(e) => {
                        setMode(e.target.value);
                        setReply(undefined);
                      }}
                    >
                      <option value="source">Find people</option>
                      <option value="enrich">Enrich a person</option>
                    </select>
                  </label>
                  <label>
                    Company domain
                    <Input required name="domain" placeholder="example.com" />
                  </label>
                  {mode === "source" ? (
                    <label>
                      Job title
                      <Input name="title" required placeholder="Head of operations" />
                    </label>
                  ) : (
                    <label>
                      Full name
                      <Input name="fullName" required />
                    </label>
                  )}
                  <label>
                    Limit in micro-USD
                    <Input name="ceiling" type="number" min={1} max={250000} defaultValue={10000} />
                  </label>
                  <p>
                    10,000 micro-USD equals $0.01. The maximum is $0.25. A workspace admin must authorize each
                    lookup.
                  </p>
                </>
              ) : view === "sources" ? (
                <>
                  <label className={styles.full}>
                    Verified claim
                    <Textarea name="statement" minLength={8} maxLength={700} required />
                  </label>
                  <label>
                    Evidence URL
                    <Input type="url" name="url" required placeholder="https://" />
                  </label>
                  <label>
                    Valid for days
                    <Input type="number" name="days" min={1} max={365} defaultValue={30} />
                  </label>
                </>
              ) : view === "domains" ? (
                <>
                  <label>
                    Mailbox name
                    <Input name="username" required placeholder="partners" />
                  </label>
                  <label>
                    Domain
                    <Input name="domain" required placeholder="example.com" />
                  </label>
                </>
              ) : p ? (
                <>
                  <label className={styles.full}>
                    One task per line, up to 100
                    <Textarea
                      name="titles"
                      required
                      rows={4}
                      placeholder="Review the referral source for Example Co."
                    />
                  </label>
                  <label>
                    Task type
                    <select name="kind">
                      {["research", "qualify", "draft", "review", "follow_up"].map((k) => (
                        <option value={k} key={k}>
                          {k.replace("_", " ")}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              ) : (
                <>
                  <label>
                    Project name
                    <Input
                      name="name"
                      required
                      maxLength={110}
                      autoComplete="off"
                      placeholder="Partner discovery"
                    />
                  </label>
                  <label>
                    Concurrent tasks
                    <Input name="slots" defaultValue={3} type="number" min={1} max={64} />
                  </label>
                </>
              )}
              <Button
                variant="outline"
                size="sm"
                className={styles.primary}
                disabled={view === "research" && !snap.admin}
              >
                {view === "research" ? "Authorize lookup" : label}
              </Button>
            </form>
          )}
          {view === "projects" && !p && (
            <div className={styles.list}>
              <div className={styles.head}>
                <span>Project</span>
                <span>Tasks</span>
                <span>Slots</span>
                <span>Status</span>
              </div>
              {snap.projects?.map((r) => (
                <Link key={r.id} className={styles.record} href={link({ projectId: r.id })}>
                  <strong>{r.name}</strong>
                  <span>{r._count.tasks}</span>
                  <span>{r.slots}</span>
                  <span>{r.paused ? "Paused" : "Open"}</span>
                </Link>
              ))}
              {!snap.projects?.length && (
                <p>Create a project to share work and limit how many tasks can run at once.</p>
              )}
            </div>
          )}
          {p && (
            <>
              <div className={styles.row}>
                <Link href={studio}>All projects</Link>
                <span className={styles.meta}>
                  {p.paused ? "Paused" : "Open"} · {snap.counts?.leased ?? 0} of {p.slots} slots in use
                </span>
                {snap.admin && (
                  <>
                    <label>
                      Slots{" "}
                      <select
                        aria-label="Concurrent tasks"
                        value={p.slots}
                        onChange={(e) =>
                          void act(
                            "configure",
                            { projectId, paused: p.paused, slots: Number(e.target.value) },
                            "Limit updated.",
                          )
                        }
                      >
                        {Array.from({ length: 64 }, (_, i) => (
                          <option key={i}>{i + 1}</option>
                        ))}
                      </select>
                    </label>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        void act(
                          "configure",
                          { projectId, paused: !p.paused, slots: p.slots },
                          p.paused ? "Claims resumed." : "New claims paused. Existing leases can still report.",
                        )
                      }
                    >
                      {p.paused ? "Resume" : "Pause"}
                    </Button>
                  </>
                )}
              </div>
              <nav aria-label="Filter tasks">
                {["", ...states].map((s) => (
                  <Link
                    key={s}
                    aria-current={s === state ? "page" : undefined}
                    href={link(s ? { projectId, state: s } : { projectId })}
                  >
                    {labels[s] ?? "All"} <span>{s ? (snap.counts?.[s] ?? 0) : total}</span>
                  </Link>
                ))}
              </nav>
              <div className={styles.list}>
                {snap.tasks?.map((t) => (
                  <div key={t.id}>
                    <div className={styles.item}>
                      <span className={styles.status} data-state={t.state}>
                        {labels[t.state]}
                      </span>
                      <div>
                        <strong>{t.title}</strong>
                        {t.result && <p>{t.result}</p>}
                        {t.leaseUntil && (
                          <p>
                            {t.mine ? "Yours" : "Assigned"} until {new Date(t.leaseUntil).toLocaleTimeString()}
                          </p>
                        )}
                      </div>
                      <span className={styles.meta}>{t.kind.replace("_", " ")}</span>
                      {t.mine && t.state === "leased" && (
                        <Button variant="outline" size="sm" onClick={() => setEdit(edit === t.id ? "" : t.id)}>
                          Report
                        </Button>
                      )}
                      {snap.admin && (t.state === "held" || (t.leaseUntil && Date.parse(t.leaseUntil) < now)) && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            if (
                              confirm(
                                "Have you checked for prior sends, charges and other effects? This returns the task to the queue.",
                              )
                            )
                              void act(
                                "release",
                                { projectId, taskId: t.id, revision: t.revision },
                                "Task returned to queue.",
                              );
                          }}
                        >
                          Requeue
                        </Button>
                      )}
                    </div>
                    {edit === t.id && (
                      <form
                        className={styles.form}
                        onSubmit={(e) => {
                          const f = formData(e);
                          void act(
                            "finish",
                            {
                              projectId,
                              taskId: t.id,
                              revision: t.revision,
                              state: field(f, "state"),
                              result: field(f, "result"),
                            },
                            "Result recorded.",
                          );
                        }}
                      >
                        <label>
                          Evidence or blocker
                          <Input name="result" required maxLength={600} />
                        </label>
                        <label>
                          Result
                          <select name="state">
                            <option value="done">Done</option>
                            <option value="held">Needs review</option>
                          </select>
                        </label>
                        <Button variant="outline" size="sm">
                          Save result
                        </Button>
                      </form>
                    )}
                  </div>
                ))}
                {!snap.tasks?.length && (
                  <p>
                    {state
                      ? "No tasks in this state."
                      : "Add your first tasks. People and agents can claim work for 15 minutes."}
                  </p>
                )}
              </div>
            </>
          )}
          {view === "research" && reply?.people && (
            <div className={styles.list}>
              <p>
                Receipt {reply.receipt?.id}. Check the name and employer before adding a contact in{" "}
                <Link href="/crm/new">CRM</Link>.
              </p>
              {!reply.people.length && <p>No verified matches.</p>}
              {reply.people.map((person, i) => (
                <div className={styles.item} key={i}>
                  <strong>{person.name}</strong>
                  <span>{person.title}</span>
                  <span>{person.email ?? person.domain}</span>
                </div>
              ))}
            </div>
          )}
          {view === "sources" && (
            <>
              <p>
                New drafts can use the five latest approved facts. Expiry or revocation removes a fact from future
                drafts. Review existing drafts separately.
              </p>
              <div className={styles.list}>
                {snap.sources?.map((s) => (
                  <div className={styles.item} key={s.id}>
                    <div>
                      <strong>{s.statement}</strong>
                      <p>
                        <a href={s.url} target="_blank" rel="noreferrer">
                          {new URL(s.url).hostname}
                        </a>{" "}
                        · Expires {date(s.expiresAt)}
                      </p>
                    </div>
                    {snap.admin && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void act("revoke", { id: s.id }, "Fact revoked.")}
                      >
                        Revoke
                      </Button>
                    )}
                  </div>
                ))}
                {!snap.sources?.length && <p>No approved facts.</p>}
              </div>
              <Link href="/settings?tab=offer">Edit offer and writing rules</Link>
            </>
          )}
          {view === "domains" && (
            <>
              <p>
                Connect <Link href="/settings?tab=connections">AgentMail</Link> first. Request an address, then use
                a domain you own or review a Cloudflare quote. Verify DNS before provisioning. Newly created{" "}
                <Link href="/settings?tab=inboxes">inboxes</Link> stay paused.
              </p>
              <div className={styles.list}>
                {snap.domains?.map((d) => (
                  <div key={d.id} className={styles.item}>
                    <div>
                      <strong>{d.address}</strong>
                      <p>{d.state.replaceAll("_", " ")}</p>
                    </div>
                    {snap.admin && d.state === "requested" && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          void act("quote", { id: d.id }, "Review this one-year price before purchase.")
                        }
                      >
                        Get price
                      </Button>
                    )}
                    {snap.admin && ["requested", "dns", "check_registration", "registering"].includes(d.state) && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (
                            confirm(
                              "Confirm ownership of " +
                                d.domain +
                                " and authorize " +
                                d.address +
                                " for AgentMail?",
                            )
                          )
                            void act("approve", { id: d.id }, "Domain checked. Review the verification state.");
                        }}
                      >
                        {d.state === "dns" ? "Verify DNS" : "I own this domain"}
                      </Button>
                    )}
                    {snap.admin && d.state === "approved" && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void act("provision", { id: d.id }, "Paused inbox created.")}
                      >
                        Create inbox
                      </Button>
                    )}
                  </div>
                ))}
                {!snap.domains?.length && <p>No address requests.</p>}
              </div>
              {quote && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (
                      confirm(
                        "Charge the connected Cloudflare account for " +
                          quote.domain +
                          " at $" +
                          (quote.cents / 100).toFixed(2) +
                          " for one year? Renewal is off.",
                      )
                    )
                      void act("buy", quote, "Check registration status in Cloudflare before adding DNS.");
                  }}
                >
                  Buy {quote.domain} for ${(quote.cents / 100).toFixed(2)}
                </Button>
              )}
              {reply?.records?.map((r, i) => (
                <p key={i}>
                  <strong>{r.type}</strong> {r.name} {r.value}
                </p>
              ))}
            </>
          )}
          <div className={styles.row}>
            {cursor && <Link href={link(base)}>First page</Link>}
            {next && <Link href={link({ ...base, cursor: next })}>Next page</Link>}
          </div>
        </fieldset>
      )}
    </div>
  );
}
