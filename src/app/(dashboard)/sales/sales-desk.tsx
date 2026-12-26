"use client";

import { useWorkspaceMarker } from "@/components/dashboard/account-controls";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, useRef, type FormEvent } from "react";
import { playIconSound } from "@/lib/sounds";
import { Briefcase } from "@/components/jiggicons";
import { ResearchControls, type Balance, type Reply } from "./research-controls";
import { Operations } from "./operations";
import type { OperatingReport } from "@/lib/sales/operations";
import styles from "./sales.module.css";

import { TaskComposer, TaskRows, labels, taskKinds, type Task, type Project } from "./project-forms";
import { Capacity, TaskPanel } from "./project-insights";
import ui from "./projects.module.css";
type Entry = { id: string; address: string; domain: string; state: string };
type Snapshot = {
  admin: boolean;
  projects?: Project[];
  project?: Project;
  counts?: Record<string, number>;
  active?: number;
  tasks?: Task[];
  next?: string;
  domains?: Entry[];
  research?: Balance;
  operations?: OperatingReport;
  cache?: boolean;
  available?: boolean;
  sources?: { id: string; statement: string; url: string; expiresAt: string }[];
};
type Quote = { domain: string; cents: number };
type Result = Reply & {
  error?: string;
  state?: string;
  summary?: string;
  id?: string;
  records?: { type: string; name: string; value: string }[];
  tasks?: Task[];
  added?: number;
  duplicates?: number;
  unlocked?: number;
  cents?: number;
  domain?: string;
};
const tabs = [
  ["projects", "Projects"],
  ["research", "Research"],
  ["sources", "Knowledge"],
  ["domains", "Domains"],
  ["operations", "Operations"],
];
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
  const q = search.get("q")?.trim() ?? "";
  const kind = search.get("kind") ?? "";
  const owner = search.get("owner") === "me" ? "me" : "";
  const task = search.get("task") ?? "";
  const cursor = search.get("cursor") ?? "";
  const hours = search.get("hours") ?? "6";
  const query: Record<string, string> =
    view === "operations"
      ? { view, hours: ["1", "6", "24"].includes(hours) ? hours : "6" }
      : view !== "projects"
        ? { view }
        : {
            ...(projectId
              ? { projectId, order: cursor && !cursor.startsWith("a1.") ? "stable" : "action" }
              : {}),
            ...(q ? { q } : {}),
            ...(kind ? { kind } : {}),
            ...(owner ? { owner } : {}),
            ...(state ? { state } : {}),
            ...(cursor ? { cursor } : {}),
          };
  return (
    <Desk
      key={JSON.stringify([query, preferenceKey])}
      {...{ projectId, state, view, cursor, preferenceKey, stream, q, kind, owner, task }}
      query={new URLSearchParams(query).toString()}
    />
  );
}

function Desk({
  view,
  q,
  kind,
  owner,
  task,
  projectId,
  state,
  cursor,
  query,
  preferenceKey,
  stream,
}: {
  view: string;
  q: string;
  kind: string;
  owner: string;
  task: string;
  projectId: string;
  state: string;
  cursor: string;
  query: string;
  preferenceKey: string;
  stream: boolean;
}) {
  const marker = useWorkspaceMarker();
  const [snap, setSnap] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(false);
  const [plan, preview] = useState(false);
  const [selected, attach] = useState<Task>();
  const claimKey = useRef("");
  function show(id: string) {
    const params = new URLSearchParams(window.location.search);
    if (id) params.set("task", id);
    else params.delete("task");
    window.history.replaceState(null, "", studio + "?" + params.toString());
  }
  async function claimNext() {
    claimKey.current ||= key();
    const result = await act(
      "claim",
      { projectId, count: 1, requestKey: claimKey.current, ...(kind ? { kind } : {}) },
      "Task assigned to you.",
    );
    if (result) {
      claimKey.current = "";
      if (result.tasks?.length) show(result.tasks[0].id);
    }
  }
  const [reply, setReply] = useState<Result>();
  const [quote, setQuote] = useState<Quote & { id: string }>();
  const [version, setVersion] = useState(0);
  const [dense, setDense] = useState(false);
  const [alerts, setAlerts] = useState(true);
  const [last, setLast] = useState("");
  const requestKey = useRef("");
  const previous = useRef<number | undefined>(undefined);
  const lock = useRef(false);

  useEffect(() => {
    let alive = true;
    let pending = false;
    const controller = new AbortController();
    let feed: EventSource | undefined;
    let queued: ReturnType<typeof setTimeout> | undefined;
    function invalidate() {
      if (document.hidden || queued || !alive) return;
      queued = setTimeout(
        () => {
          queued = undefined;
          void refresh();
        },
        view === "operations" ? 5000 : view === "research" ? 2400 : 1000,
      );
    }
    function visibility() {
      if (document.hidden) {
        feed?.close();
        feed = undefined;
        return;
      }
      if (stream && ["projects", "research", "operations"].includes(view) && !feed) {
        feed = new EventSource("/api/sales/stream");
        feed.onmessage = invalidate;
      }
      void refresh();
    }
    let ticks = 0;
    const timer = setInterval(
      () => {
        if (!document.hidden && (view === "operations" || feed?.readyState !== 1 || ++ticks % 5 === 0))
          void refresh();
      },
      view === "operations" ? 30000 : projectId ? 6000 : 20000,
    );
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(preferenceKey) : null;
    if (channel)
      channel.onmessage = () => {
        invalidate();
      };
    async function refresh() {
      if (pending || lock.current || !alive) {
        if (pending) invalidate();
        return;
      }
      pending = true;
      try {
        const res = await fetch("/api/sales?" + query, {
          headers: marker ? { "x-scalar-view": marker } : {},
          cache: "no-store",
          signal: controller.signal,
        });
        const value = await res.json();
        if (!res.ok) {
          if (alive && [401, 403].includes(res.status)) setSnap(undefined);
          throw new Error(value.error ?? "Sign in again to refresh.");
        }
        if (!alive) return;
        const count = value.operations
          ? value.operations.fleet.held +
            value.operations.review.maybeSent +
            value.operations.review.unresolved +
            (value.operations.events?.dropped ?? 0)
          : (value.counts?.held ?? 0);
        if (previous.current !== undefined && count > previous.current && alerts)
          setNotice("New work needs review.");
        previous.current = count;
        setSnap(value);
        setLast(new Date().toISOString());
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
      clearTimeout(queued);
      controller.abort();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [query, projectId, version, alerts, preferenceKey, stream, view, marker]);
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
        headers: { "Content-Type": "application/json", ...(marker ? { "x-scalar-view": marker } : {}) },
        body: JSON.stringify({ action, data }),
      });
      const result: Result = await res.json();
      if (!res.ok) throw new Error(result.error ?? "Action failed.");
      if (action === "quote" && result.domain && result.cents)
        setQuote({ id: (data as { id: string }).id, domain: result.domain, cents: result.cents });
      else setQuote(undefined);
      const researchLookup = ["prospects", "accounts", "addresses"].includes(action);
      if (!researchLookup) setReply(result);
      setNotice(
        (action === "run_research" || action === "apply_research") && result.summary
          ? result.summary
          : action === "batch" && result.added !== undefined
            ? result.added +
              " added" +
              (result.duplicates ? ", " + result.duplicates + " already in the project." : ".")
            : action === "finish" && result.unlocked
              ? "Result recorded. " + result.unlocked + " ready."
              : action === "claim" && !result.tasks?.length
                ? "No work available. Check the slot limit."
                : researchLookup && result.replayed
                  ? "Existing receipt reused. No new charge."
                  : message,
      );
      attach(undefined);
      setOpen(false);
      requestKey.current = "";
      if (action !== "quote") {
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
    const f = formData(e);
    const value = (k: string) => field(f, k);
    if (!requestKey.current) requestKey.current = key();
    const request = requestKey.current;
    if (view === "sources")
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
      void act(
        "create",
        { key: request, name: value("name"), slots: Number(value("slots")) },
        "Project created.",
      );
  }
  const p = snap?.project;
  const total = Object.values(snap?.counts ?? {}).reduce((a, b) => a + b, 0);
  const next = snap?.next;
  const filters = {
    ...(projectId ? { projectId } : {}),
    ...(kind ? { kind } : {}),
    ...(owner ? { owner } : {}),
    ...(q ? { q } : {}),
  };
  const base = { ...filters, ...(state ? { state } : {}) };
  function adjust(name: string, value: string) {
    const params = new URLSearchParams(base);
    if (value) params.set(name, value);
    else params.delete(name);
    window.history.replaceState(null, "", studio + "?" + params.toString());
  }
  const filterForm = (
    <form
      className={ui.search}
      onSubmit={(e) => {
        e.preventDefault();
        adjust("q", field(new FormData(e.currentTarget), "q"));
      }}
    >
      <Input
        name="q"
        type="search"
        maxLength={80}
        defaultValue={q}
        placeholder={p ? "Find a task" : "Find a project"}
        aria-label={p ? "Search tasks" : "Search projects"}
      />
      <Button type="submit" variant="outline" size="sm">
        Search
      </Button>
      {p && (
        <>
          <select aria-label="Filter task type" value={kind} onChange={(e) => adjust("kind", e.target.value)}>
            <option value="">All types</option>
            {Object.entries(taskKinds).map(([value, name]) => (
              <option value={value} key={value}>
                {name}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-pressed={owner === "me"}
            onClick={() => adjust("owner", owner ? "" : "me")}
          >
            Assigned to me
          </Button>
        </>
      )}
      {(q || kind || owner) && <Link href={p ? link({ projectId }) : studio}>Clear filters</Link>}
    </form>
  );
  const label =
    view === "sources"
      ? "Approve fact"
      : view === "domains"
        ? "Request address"
        : p
          ? "Add tasks"
          : "New project";
  return (
    <div className={styles.desk} data-density={dense ? "compact" : "standard"}>
      <div className={styles.row}>
        <h1>
          {view === "projects"
            ? projectId
              ? "Project tasks"
              : "Projects"
            : tabs.find((t) => t[0] === view)?.[1]}
        </h1>
        <span className={styles.meta}>
          {last
            ? "Updated " +
              new Date(last).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
            : "Connecting"}
        </span>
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
            <Button
              variant="outline"
              size="sm"
              aria-label="Dismiss notification"
              onClick={() => setNotice("")}
            >
              Dismiss
            </Button>
          </div>
        )}
      </div>
      {snap && (
        <fieldset disabled={busy}>
          {view === "operations" && snap.operations && (
            <Operations report={snap.operations} admin={snap.admin} />
          )}
          {view !== "research" && view !== "operations" && (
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
                  onClick={() => void claimNext()}
                  disabled={
                    p.paused ||
                    !snap.counts?.ready ||
                    !!owner ||
                    !!q ||
                    (snap.active ?? snap.counts.leased ?? 0) >= p.slots
                  }
                  title={
                    q || owner
                      ? "Clear search and assignment filters or open a specific task to claim it."
                      : undefined
                  }
                >
                  Claim next
                </Button>
              )}
              {(view !== "sources" || snap.admin) && (
                <Button
                  variant="outline"
                  size="sm"
                  className={styles.primary}
                  onClick={() => {
                    setOpen((o) => !o);
                    attach(undefined);
                  }}
                >
                  {open ? "Cancel" : label}
                </Button>
              )}
            </div>
          )}
          {view === "research" && snap.research && (
            <ResearchControls
              admin={snap.admin}
              balance={snap.research}
              act={act}
              cache={!!snap.cache}
              available={!!snap.available}
              updated={last}
            />
          )}
          {open && p && (
            <TaskComposer key={selected?.id ?? "new"} act={act} projectId={projectId} selected={selected} />
          )}
          {open && !p && view !== "research" && view !== "operations" && (
            <form className={styles.form} onSubmit={submit}>
              {view === "sources" ? (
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
              <Button variant="outline" size="sm" className={styles.primary}>
                {label}
              </Button>
            </form>
          )}
          {view === "projects" && !p && filterForm}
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
                <p>
                  {q
                    ? "No projects match this search."
                    : "Create a project to share work and limit how many tasks can run at once."}
                </p>
              )}
            </div>
          )}
          {p && (
            <>
              <div className={styles.row} data-project-controls>
                <Link href={studio}>All projects</Link>
                <span className={styles.meta}>
                  {p.paused ? "Paused" : "Open"} · {snap.active ?? snap.counts?.leased ?? 0} of {p.slots}{" "}
                  slots in use
                </span>
                <Button
                  variant="outline"
                  type="button"
                  size="sm"
                  aria-expanded={plan}
                  onClick={() => preview(!plan)}
                >
                  {plan ? "Hide capacity" : "Capacity"}
                </Button>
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
                            {
                              projectId,
                              revision: p.revision,
                              paused: p.paused,
                              slots: Number(e.target.value),
                            },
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
                          { projectId, revision: p.revision, paused: !p.paused, slots: p.slots },
                          p.paused
                            ? "Claims resumed."
                            : "New claims paused. Existing leases can still report.",
                        )
                      }
                    >
                      {p.paused ? "Resume" : "Pause"}
                    </Button>
                  </>
                )}
              </div>
              {plan && (
                <Capacity
                  project={p}
                  admin={snap.admin}
                  act={act}
                  show={show}
                  version={JSON.stringify([p.revision, snap.counts, version])}
                />
              )}
              {filterForm}
              <nav aria-label="Filter tasks">
                {["", ...states].map((s) => (
                  <Link
                    key={s}
                    aria-current={s === state ? "page" : undefined}
                    href={link(s ? { ...filters, state: s } : filters)}
                  >
                    {labels[s] ?? "All"} <span>{s ? (snap.counts?.[s] ?? 0) : total}</span>
                  </Link>
                ))}
              </nav>
              <div className={styles.list}>
                {!!snap.tasks?.length && <TaskRows rows={snap.tasks} admin={snap.admin} show={show} />}
                <TaskPanel
                  id={task}
                  project={p}
                  version={last}
                  admin={snap.admin}
                  act={act}
                  problem={problem}
                  show={show}
                  close={() => show("")}
                  busy={busy}
                  attach={(t) => {
                    show("");
                    attach(t);
                    setOpen(true);
                    window.requestAnimationFrame(() =>
                      document.querySelector<HTMLTextAreaElement>('textarea[name="titles"]')?.focus(),
                    );
                  }}
                />
                {!snap.tasks?.length && (
                  <p>
                    {state || q || owner || kind
                      ? "No tasks match these filters."
                      : "Add your first tasks. People and agents can claim work for 15 minutes."}
                  </p>
                )}
              </div>
            </>
          )}
          {view === "sources" && (
            <>
              <p>
                New drafts can use the five latest approved facts. Expiry or revocation removes a fact from
                future drafts. Review existing drafts separately.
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
                Connect <Link href="/settings?tab=connections">AgentMail</Link> first. Request an address,
                then use a domain you own or review a Cloudflare quote. Verify DNS before provisioning. Newly
                created <Link href="/settings?tab=inboxes">inboxes</Link> stay paused.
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
                    {snap.admin &&
                      ["requested", "dns", "check_registration", "registering"].includes(d.state) && (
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
                              void act(
                                "approve",
                                { id: d.id },
                                "Domain checked. Review the verification state.",
                              );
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
