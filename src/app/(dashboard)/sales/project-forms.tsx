"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { RequirementFields, type Requirement } from "./project-research";
import { micros } from "@/lib/sales/amount";
import { checkSpec, type Check } from "@/lib/sales/research-spec";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SlidingTabs } from "@/components/ui/sliding-tabs";
import styles from "./sales.module.css";
import ui from "./projects.module.css";

export const taskKinds = {
  research: "Research",
  qualify: "Qualify",
  draft: "Draft",
  review: "Review",
  follow_up: "Follow up",
};
export const labels: Record<string, string> = {
  ready: "Ready",
  waiting: "Waiting",
  leased: "In progress",
  held: "Needs review",
  done: "Done",
};
export type Project = {
  id: string;
  name: string;
  paused: boolean;
  slots: number;
  revision: number;
  _count: { tasks: number };
};
export type Task = {
  id: string;
  number?: number;
  requestKey: string;
  check?: Check;
  title: string;
  kind: string;
  state: string;
  mine: boolean;
  revision: number;
  result?: string | null;
  leaseUntil?: string | null;
  dueAt?: string | null;
  estimateSeconds?: number | null;
  waitingFor?: number;
  attempts?: number;
};
export type Action = (
  action: string,
  data: object,
  message: string,
) => Promise<{ tasks?: Task[]; id?: string; unlocked?: number; summary?: string } | undefined>;
export function kindLabel(kind: string) {
  return taskKinds[kind as keyof typeof taskKinds] ?? kind.replaceAll("_", " ");
}
export function dateTime(v: string) {
  return new Date(v).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

type Mode = "many" | "series" | "accounts";
const chain = ["research", "qualify", "draft", "review"] as const;
const taskTitle = {
  research: "Verify company and buyer evidence",
  qualify: "Check fit and contact restrictions",
  draft: "Draft from approved evidence",
  review: "Review the draft and record a decision",
};
const split = (v: string) =>
  v
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean);
export function TaskComposer({
  projectId,
  act,
  selected,
}: {
  projectId: string;
  act: Action;
  selected?: Task;
}) {
  const [mode, change] = useState<Mode>("many");
  const [lines, edit] = useState("");
  const [requirement, chooseRequirement] = useState<Requirement>("manual");
  const verified = mode === "accounts" && requirement !== "manual";
  const [issue, setIssue] = useState("");
  const [prefix, setPrefix] = useState("");
  const [needed, choose] = useState(selected?.requestKey ?? "");
  const request = useRef({ id: "", data: "" });
  const items = split(lines);
  const count = items.length * (mode === "accounts" ? 4 : 1);
  const limit = mode === "accounts" ? 25 : 100;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const dependencies = split(needed);
    if (!items.length || items.length > limit) return setIssue("Enter between 1 and " + limit + " lines.");
    if (items.some((item) => item.length > (mode === "accounts" ? 180 : 240)))
      return setIssue(
        mode === "accounts"
          ? "Keep each account under 181 characters."
          : "Keep each task under 241 characters.",
      );
    if (new Set(items.map((t) => t.toLowerCase())).size !== items.length)
      return setIssue("Remove duplicate lines or give each task a distinct title.");
    if (dependencies.length > 16 || new Set(dependencies).size !== dependencies.length)
      return setIssue("Use up to 16 distinct prerequisite keys.");
    if (dependencies.some((key) => key.length > 100)) return setIssue("Use task keys up to 100 characters.");
    const due = value("due");
    if (due && !Number.isFinite(Date.parse(due))) return setIssue("Enter a valid due date and time.");
    const options = {
      ...(value("minutes") ? { estimateSeconds: Math.round(Number(value("minutes")) * 60) } : {}),
      ...(due ? { dueAt: new Date(due).toISOString() } : {}),
    };
    const kind = value("kind");
    let checks: Check[] = [];
    if (verified) {
      const maxCostMicros = micros(value("maximum"), 250000);
      if (!maxCostMicros) return setIssue("Use a positive limit up to $0.25, with up to six decimal places.");
      try {
        checks = items.map((domain) =>
          checkSpec({
            domain,
            mode: requirement,
            maxCostMicros,
            ...(requirement === "people"
              ? { limit: Number(value("peopleCount")), title: value("targetRole") || undefined }
              : {}),
          }),
        );
      } catch {
        return setIssue(
          "Check each company domain. Use acme.test without a path or protocol. For people, choose 1 to 20 results.",
        );
      }
    }
    const payload = JSON.stringify([mode, items, kind, dependencies, options, prefix.trim(), checks]);
    if (!request.current.id || request.current.data !== payload)
      request.current = { id: crypto.randomUUID(), data: payload };
    const base = prefix.trim() || request.current.id;
    const key = (i: number) => base + "-" + (i + 1);
    const tasks = items.flatMap((title, i) => {
      if (mode === "accounts")
        return chain.map((step, j) => ({
          key: key(i) + "-" + step,
          kind: step,
          title:
            title +
            " / " +
            (step === "research" && verified
              ? requirement === "company"
                ? "Check company domain"
                : "Find named buyers"
              : taskTitle[step]),
          ...(step === "research" && verified ? { check: checks[i] } : {}),
          dependsOn: j ? [key(i) + "-" + chain[j - 1]] : dependencies,
          ...options,
        }));
      return [
        {
          key: key(i),
          title,
          kind,
          dependsOn: mode === "series" && i ? [key(i - 1)] : dependencies,
          ...options,
        },
      ];
    });
    void act("batch", { projectId, tasks }, "Tasks added.");
  }
  return (
    <form className={ui.composer} onSubmit={submit} onChange={() => setIssue("")}>
      <SlidingTabs<Mode>
        label="Task layout"
        value={mode}
        onChange={(v) => {
          change(v);
          setIssue("");
        }}
        options={[
          { value: "many", label: "Independent" },
          { value: "series", label: "In sequence" },
          { value: "accounts", label: "Account review" },
        ]}
      />
      {mode === "accounts" && (
        <p>
          Each account gets four steps. Research, qualify, draft and review run in order. Accounts can
          progress in parallel. No messages are sent.
        </p>
      )}
      {mode === "series" && <p>Each task waits for the previous result. A hold stops the sequence.</p>}
      <label>
        {verified
          ? "One domain per line"
          : mode === "accounts"
            ? "One company or domain per line"
            : "One task per line"}
        , up to {limit}
        <Textarea
          name="titles"
          required
          value={lines}
          onChange={(e) => edit(e.target.value)}
          maxLength={25000}
          rows={4}
          placeholder={mode === "accounts" ? "northwind.example" : "Verify the buyer’s current role"}
        />
      </label>
      {mode === "accounts" && (
        <RequirementFields value={requirement} count={items.length} choose={chooseRequirement} />
      )}
      <div className={ui.inputs}>
        {mode !== "accounts" && (
          <label>
            Task type
            <select name="kind">
              {Object.entries(taskKinds).map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Minutes per task
          <Input name="minutes" type="number" step="1" min="1" max="1440" placeholder="Optional" />
        </label>
        <label>
          Due in local time
          <Input name="due" type="datetime-local" />
        </label>
      </div>
      <details open={selected ? true : undefined} className={ui.advanced}>
        <summary>Prerequisites and task keys{needed ? " (" + split(needed).length + ")" : ""}</summary>
        <div className={ui.inputs}>
          <label>
            Wait for these task keys
            <Textarea
              name="depends"
              rows={2}
              value={needed}
              maxLength={1650}
              placeholder="One key per line"
              onChange={(e) => choose(e.target.value)}
            />
          </label>
          <label>
            Key prefix
            <Input
              name="prefix"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              maxLength={70}
              placeholder="Generated automatically"
            />
          </label>
        </div>
        <p>
          Copy keys from a task. All listed prerequisites must finish first. A prefix such as pilot gives keys
          like {mode === "accounts" ? "pilot-1-research" : "pilot-1"}. Reuse it only to retry the same batch.
        </p>
      </details>
      {issue && <div role="alert">{issue}</div>}
      <div className={ui.inline}>
        <span className={styles.meta}>
          {count} {count === 1 ? "task" : "tasks"}
          {mode === "accounts"
            ? items.length === 1
              ? " for 1 account"
              : " across " + items.length + " accounts"
            : ""}
        </span>
        <Button type="submit" size="sm" variant="outline" className={styles.primary}>
          Add to project
        </Button>
      </div>
    </form>
  );
}

export function TaskRows({
  rows,
  admin,
  show,
}: {
  rows: Task[];
  admin: boolean;
  show: (id: string) => void;
}) {
  return (
    <ul className={ui.tasks}>
      {rows.map((t) => (
        <li key={t.id}>
          <span className={styles.status} data-state={t.state}>
            {labels[t.state]}
          </span>
          <div>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              className={ui.textButton}
              onClick={() => show(t.id)}
            >
              {t.title}
            </Button>
            {t.result && <p>{t.result}</p>}
            {!!t.waitingFor && (
              <p>
                Waiting on {t.waitingFor} {t.waitingFor === 1 ? "task" : "tasks"}
              </p>
            )}
            {t.leaseUntil && (
              <p>
                {t.mine ? "Yours" : "Assigned"} until {dateTime(t.leaseUntil)}
              </p>
            )}
          </div>
          <span>{t.check ? "Treg research" : kindLabel(t.kind)}</span>
          <span>
            {t.dueAt
              ? "Due " + dateTime(t.dueAt)
              : t.estimateSeconds
                ? Math.ceil(t.estimateSeconds / 60) + " min"
                : ""}
          </span>
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => show(t.id)}
            aria-label={
              (t.mine && t.state === "leased" && !t.check
                ? "Report"
                : admin && t.state === "held"
                  ? "Review"
                  : "Open") +
              " " +
              t.title
            }
          >
            {t.mine && t.state === "leased" && !t.check
              ? "Report"
              : admin && t.state === "held"
                ? "Review"
                : "Open"}
          </Button>
        </li>
      ))}
    </ul>
  );
}
