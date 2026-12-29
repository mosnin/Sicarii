"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ResearchStep, type Evidence } from "./project-research";
import { useSalesRead } from "@/components/dashboard/use-sales-read";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Sheet,
  SheetContent,
  SheetClose,
  SheetTitle,
  SheetHeader,
  SheetBody,
  SheetDescription,
} from "@/components/ui/sheet";
import { dateTime, labels, kindLabel, type Task, type Action, type Project } from "./project-forms";
import styles from "./sales.module.css";
import ui from "./projects.module.css";

type Plan = {
  slots: number;
  revision: number;
  paused: boolean;
  open: number;
  unit: "steps" | "seconds";
  total: number;
  critical: number;
  estimated: number;
  holds: number;
  blocked: number;
  overdue: number;
  impossibleDeadlines: number | null;
  inFlight: number;
  steps: Task[];
  pathLength: number;
  asOf: string;
  options: { slots: number; lower: number; schedule: number }[];
};
type History = {
  revision: number;
  action: string | null;
  state: string;
  by: string;
  createdAt: string;
  evidence: string | null;
};
type View = {
  research?: Evidence;
  schedule?: { run: number; planId?: string; requestId?: string; reviewUntil?: string | null };
  task: Task;
  prerequisites: Task[];
  dependents: Task[];
  dependentCount: number;
  history: History[];
  before: number | null;
};
function duration(n: number, timed: boolean) {
  if (!timed) return n.toLocaleString() + " " + (n === 1 ? "step" : "steps");
  if (n < 60) return n + "s";
  if (n < 3600) return Math.floor(n / 60) + "m" + (n % 60 ? " " + (n % 60) + "s" : "");
  return (
    Math.floor(n / 3600) +
    "h" +
    (Math.floor((n % 3600) / 60) ? " " + Math.floor((n % 3600) / 60) + "m" : "") +
    (n % 60 ? " " + (n % 60) + "s" : "")
  );
}

function Trouble({ problem, retry }: { problem: string; retry: () => void }) {
  return (
    <p role="alert">
      {problem}{" "}
      <Button size="sm" variant="outline" type="button" onClick={retry}>
        Retry
      </Button>
    </p>
  );
}

export function Capacity({
  project: p,
  version,
  show,
  act,
  admin,
}: {
  project: Project;
  version: string;
  show: (id: string) => void;
  act: Action;
  admin: boolean;
}) {
  const {
    row: r,
    problem,
    refresh,
  } = useSalesRead<Plan>("view=plan&projectId=" + encodeURIComponent(p.id), version);
  const [proposed, propose] = useState<{ slots: number; revision: number }>();
  if (!r)
    return problem ? (
      <Trouble problem={problem} retry={refresh} />
    ) : (
      <p role="status">Calculating capacity…</p>
    );
  const timed = r.unit === "seconds";
  const fmt = (n: number) => duration(n, timed);
  const current = r.options.find((o) => o.slots === r.slots)!;
  const pending = proposed && proposed.revision === r.revision ? proposed.slots : undefined;
  return (
    <section className={ui.capacity} aria-labelledby="capacity-title">
      <div className={ui.inline}>
        <h2 id="capacity-title">Capacity</h2>
        <span className={styles.meta}>{dateTime(r.asOf)}</span>
        <Button size="sm" type="button" variant="outline" onClick={refresh}>
          Recalculate
        </Button>
      </div>
      {!r.open ? (
        <p>No open work to schedule.</p>
      ) : (
        <>
          <dl className={ui.facts}>
            <div>
              <dt>Open work</dt>
              <dd>{r.open.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Longest chain</dt>
              <dd>{fmt(r.critical)}</dd>
            </div>
            <div>
              <dt>Waiting on holds</dt>
              <dd>{r.blocked.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Overdue</dt>
              <dd>{r.overdue.toLocaleString()}</dd>
            </div>
          </dl>
          {r.paused && <p>Claims are paused. The scenario assumes work resumes.</p>}
          {r.holds > 0 && (
            <p>
              {r.holds} {r.holds === 1 ? "task needs" : "tasks need"} review. Resolve holds before using these
              estimates.
            </p>
          )}
          {!timed && (
            <p>
              {r.estimated} of {r.open} tasks have estimates. Each unfinished task counts as one step.
            </p>
          )}
          {!!r.impossibleDeadlines && (
            <p>
              {r.impossibleDeadlines} {r.impossibleDeadlines === 1 ? "deadline is" : "deadlines are"} already
              out of reach at the entered durations, even with unlimited slots.
            </p>
          )}
          <div className={ui.compare}>
            <div>
              <h3>Slot comparison</h3>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Slots</th>
                    <th scope="col">Minimum</th>
                    <th scope="col">Schedule</th>
                    {admin && (
                      <th scope="col">
                        <span className="sr-only">Select slot limit</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {r.options.map((o) => (
                    <tr key={o.slots} data-active={o.slots === r.slots}>
                      <th scope="row">
                        {o.slots}
                        {o.slots === r.slots && <span className="sr-only"> current</span>}
                      </th>
                      <td>{fmt(o.lower)}</td>
                      <td>{fmt(o.schedule)}</td>
                      {admin && (
                        <td>
                          {o.slots === r.slots ? (
                            "Current"
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              type="button"
                              aria-label={"Compare " + o.slots + " slots"}
                              onClick={() => propose({ slots: o.slots, revision: r.revision })}
                            >
                              {pending === o.slots ? "Selected" : "Select"}
                            </Button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              {!!pending && admin && (
                <div className={ui.adjust}>
                  <p>
                    Move from {r.slots} to {pending} slots. The modeled schedule changes from{" "}
                    {fmt(current.schedule)} to {fmt(r.options.find((o) => o.slots === pending)!.schedule)}.
                    Active leases stay with their owners.
                  </p>
                  <div className={ui.inline}>
                    <Button size="sm" variant="outline" type="button" onClick={() => propose(undefined)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      type="button"
                      className={styles.primary}
                      onClick={() =>
                        void act(
                          "configure",
                          { projectId: p.id, slots: pending, paused: r.paused, revision: r.revision },
                          "Slot limit updated.",
                        ).then(() => {
                          propose(undefined);
                          refresh();
                        })
                      }
                    >
                      Apply {pending} {pending === 1 ? "slot" : "slots"}
                    </Button>
                  </div>
                </div>
              )}
            </div>
            <div>
              <h3>Critical path</h3>
              <ol className={ui.path}>
                {r.steps.map((t, i) => (
                  <li key={t.id}>
                    <span>{i + 1}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className={ui.textButton}
                      onClick={() => show(t.id)}
                    >
                      {t.title}
                    </Button>
                    <span>{timed ? fmt(t.estimateSeconds!) : kindLabel(t.kind)}</span>
                  </li>
                ))}
              </ol>
              {r.pathLength > r.steps.length && (
                <p>
                  First {r.steps.length} of {r.pathLength} tasks shown.
                </p>
              )}
            </div>
          </div>
          <p className={ui.note}>
            The minimum is a lower bound. The schedule models the longest remaining chain first, with all open
            tasks at full duration. Live claims use arrival order. Review time, quotas and provider delays can
            extend delivery.
          </p>
        </>
      )}
    </section>
  );
}

type PanelProps = {
  project: Project;
  id: string;
  version: string;
  admin: boolean;
  busy: boolean;
  problem: string;
  act: Action;
  show: (id: string) => void;
  close: () => void;
  attach: (task: Task) => void;
};
const who: Record<string, string> = {
  you: "You",
  person: "Teammate",
  agent: "Agent",
  "system:expiry": "Lease expired",
  "system:admetos": "Admetos",
  "system:prerequisites": "Prerequisites met",
};
export function TaskPanel(props: PanelProps) {
  const { id, close } = props;
  return (
    <Sheet
      open={!!id}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <SheetContent className={ui.sheet} showCloseButton={false}>
        <SheetClose asChild>
          <Button type="button" variant="ghost" size="sm" className={ui.closeRecord}>
            Close
          </Button>
        </SheetClose>
        {id && <TaskRecord key={id} {...props} />}
      </SheetContent>
    </Sheet>
  );
}

function TaskRecord({ id, project, version, busy, problem, show, admin, act, attach }: PanelProps) {
  const [pages, jump] = useState<number[]>([]);
  const [feedback, tell] = useState("");
  const [copied, setCopied] = useState("");
  const [inputs, open] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const request = useRef("");
  const projectId = project.id;
  const before = pages.at(-1);
  const path = new URLSearchParams({
    view: "task",
    projectId,
    taskId: id,
    ...(before !== undefined ? { before: String(before) } : {}),
  });
  const { row: r, problem: error, refresh } = useSalesRead<View>(path.toString(), version);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, []);
  const t = r?.task;
  const remaining = t?.leaseUntil ? new Date(t.leaseUntil).getTime() - now : 0;
  const actions = { projectId, taskId: id, revision: t?.revision };
  async function perform(name: string, params: object, message: string) {
    tell("");
    const response = await act(name, params, message);
    if (response) {
      const ok = name !== "claim" || response.tasks?.length;
      tell(
        ok ? (response.summary ?? message) : "No slots or task no longer available. Refresh before retrying.",
      );
      open(false);
      request.current = "";
      jump([]);
    }
    refresh();
  }
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label + " copied.");
    } catch {
      setCopied("Select and copy the task key below.");
    }
  }
  function related(items: Task[], blank: string) {
    if (!items.length) return <p>{blank}</p>;
    return (
      <ul className={ui.related}>
        {items.map((row) => (
          <li key={row.id}>
            <div>
              <Button variant="ghost" size="sm" className={ui.textButton} onClick={() => show(row.id)}>
                {row.title}
              </Button>
              <span data-state={row.state}>{labels[row.state]}</span>
            </div>
            {row.result && <p>{row.result}</p>}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <>
      <SheetHeader>
        <SheetTitle>{t?.title ?? "Task details"}</SheetTitle>
        <SheetDescription>
          {project.name}
          {t?.number ? " #" + t.number : ""}
          {t ? " / " + kindLabel(t.kind) : ""}
        </SheetDescription>
      </SheetHeader>
      <SheetBody className={ui.record}>
        {error ? (
          <Trouble problem={error} retry={refresh} />
        ) : !r || !t ? (
          <p role="status">Loading task…</p>
        ) : (
          <>
            <div className={ui.inline}>
              <span className={styles.status} data-state={t.state}>
                {labels[t.state]}
              </span>
              <Button size="sm" variant="outline" onClick={() => void copy(t.requestKey, "Key")}>
                Copy key
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void copy(
                    location.origin + "/sales?" + new URLSearchParams({ projectId, task: id }),
                    "Link",
                  )
                }
              >
                Copy link
              </Button>
            </div>
            <code>{t.requestKey}</code>
            <div role="status">{copied}</div>
            <dl className={ui.properties}>
              <div>
                <dt>Due</dt>
                <dd>{t.dueAt ? dateTime(t.dueAt) : "No deadline"}</dd>
              </div>
              <div>
                <dt>Estimate</dt>
                <dd>{t.estimateSeconds ? duration(t.estimateSeconds, true) : "Not set"}</dd>
              </div>
              <div>
                <dt>Attempts</dt>
                <dd>{t.attempts ?? 0}</dd>
              </div>
              <div>
                <dt>Revision</dt>
                <dd>{t.revision}</dd>
              </div>
              {t.leaseUntil && (
                <div>
                  <dt>{t.mine ? "Your lease" : "Lease"}</dt>
                  <dd>{remaining > 0 ? "Until " + dateTime(t.leaseUntil) : "Expired"}</dd>
                </div>
              )}
            </dl>
            {t.result && <p className={ui.outcome}>{t.result}</p>}
            {problem && <p role="alert">{problem}</p>}
            <p role="status">{feedback !== t.result ? feedback : ""}</p>
            <fieldset className={ui.operations} disabled={busy}>
              {r.schedule && (
                <div className={ui.inline}>
                  {r.schedule.planId ? (
                    <>
                      <Button variant="outline" size="sm" asChild>
                        <Link href={"/autopilot?plan=" + r.schedule.planId + "&run=" + r.schedule.run}>
                          Review run {r.schedule.run}
                        </Link>
                      </Button>
                      {r.schedule.requestId &&
                      r.schedule.reviewUntil &&
                      Date.parse(r.schedule.reviewUntil) > now ? (
                        <Button size="sm" variant="outline" asChild>
                          <Link href={"/sales?view=research&request=" + r.schedule.requestId}>
                            Company evidence
                          </Link>
                        </Button>
                      ) : (
                        <span>Review window closed</span>
                      )}
                    </>
                  ) : (
                    <p>Ask a workspace admin to review the evidence from run {r.schedule.run}.</p>
                  )}
                </div>
              )}
              {t.check && (
                <ResearchStep
                  key={t.revision}
                  task={{ ...t, check: t.check }}
                  admin={admin}
                  projectId={projectId}
                  paused={project.paused}
                  evidence={r.research}
                  now={now}
                  perform={perform}
                  remaining={remaining}
                />
              )}
              <div className={ui.inline}>
                {t.state === "ready" && (!t.check || admin) && (
                  <Button
                    size="sm"
                    disabled={project.paused}
                    onClick={() => {
                      request.current ||= crypto.randomUUID();
                      void perform(
                        "claim",
                        { projectId, taskId: id, count: 1, requestKey: request.current },
                        "Task assigned to you.",
                      );
                    }}
                  >
                    {project.paused ? "Project paused" : "Claim this task"}
                  </Button>
                )}
                {t.mine &&
                  t.state === "leased" &&
                  remaining > 0 &&
                  remaining <= 300000 &&
                  r.research?.revision !== t.revision &&
                  !project.paused && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void perform("renew", actions, "Lease renewed.")}
                    >
                      Renew lease
                    </Button>
                  )}
                <Button size="sm" variant="outline" onClick={() => attach(t)}>
                  Add dependent tasks
                </Button>
                {admin && t.state === "held" && (!r.research || r.research.state === "released") && (
                  <Button size="sm" variant="outline" aria-expanded={inputs} onClick={() => open(!inputs)}>
                    {inputs ? "Cancel" : "Requeue"}
                  </Button>
                )}
              </div>
              {admin && t.state === "held" && inputs && (!r.research || r.research.state === "released") && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void perform(
                      "release",
                      { ...actions, evidence: String(f.get("evidence") ?? "").trim() },
                      "Returned to queue.",
                    );
                  }}
                >
                  <label>
                    Reconciliation note
                    <Input
                      name="evidence"
                      required
                      minLength={4}
                      maxLength={600}
                      placeholder="Reference a receipt or decision"
                    />
                  </label>
                  <div className={ui.check}>
                    <Checkbox
                      name="confirm"
                      required
                      value="yes"
                      ids={{ hiddenInput: "confirm-effects", label: "effects-label" }}
                      aria-labelledby="effects-label"
                    />
                    <label id="effects-label" htmlFor="confirm-effects">
                      I checked for previous sends, charges and other effects.
                    </label>
                  </div>
                  <Button size="sm" type="submit">
                    Return to queue
                  </Button>
                </form>
              )}
              {t.mine && t.state === "leased" && remaining > 0 && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void perform(
                      "finish",
                      {
                        ...actions,
                        state: t.check ? "held" : f.get("state"),
                        result: String(f.get("result") ?? "").trim(),
                      },
                      "Result recorded.",
                    );
                  }}
                >
                  <label>
                    {t.check ? "Reason for review" : "Evidence or blocker"}
                    <Input
                      name="result"
                      required
                      maxLength={600}
                      placeholder={t.check ? "What needs checking?" : "A brief finding or receipt ID"}
                    />
                  </label>
                  <div className={ui.inline}>
                    {!t.check && (
                      <select aria-label="Result state" name="state">
                        <option value="done">Done</option>
                        <option value="held">Needs review</option>
                      </select>
                    )}
                    <Button size="sm" type="submit" variant={t.check ? "outline" : "default"}>
                      {t.check ? "Hold for review" : "Save result"}
                    </Button>
                  </div>
                </form>
              )}
            </fieldset>
            <h3>Prerequisites</h3>
            {related(r.prerequisites, "This task can start independently.")}
            <h3>
              Dependent tasks <span>{r.dependentCount}</span>
            </h3>
            {related(r.dependents, "No tasks depend on this one.")}
            {r.dependentCount > r.dependents.length && <p>Showing the first {r.dependents.length} tasks.</p>}
            <h3>History</h3>
            <ol className={ui.history}>
              {r.history.map((h) => (
                <li key={h.revision}>
                  <div>
                    <strong>
                      {h.action === "renew"
                        ? "Lease renewed"
                        : h.action === "run_research"
                          ? h.state === "done"
                            ? "Research verified"
                            : "Research held"
                          : h.action === "apply_research"
                            ? "Receipt applied"
                            : h.action === "release"
                              ? "Requeued"
                              : labels[h.state]}
                    </strong>
                    <span>{dateTime(h.createdAt)}</span>
                  </div>
                  <p>
                    {who[h.by] ?? "System"} · Revision {h.revision}
                  </p>
                  {h.evidence && <p>{h.evidence}</p>}
                </li>
              ))}
            </ol>
            <div className={ui.inline}>
              {pages.length > 0 && (
                <Button size="sm" variant="outline" onClick={() => jump(pages.slice(0, -1))}>
                  Newer
                </Button>
              )}
              {r.before !== null && (
                <Button size="sm" variant="outline" onClick={() => jump([...pages, r.before!])}>
                  Older
                </Button>
              )}
            </div>
          </>
        )}
      </SheetBody>
    </>
  );
}
