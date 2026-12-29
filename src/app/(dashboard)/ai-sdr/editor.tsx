"use client";

import Link from "next/link";
import { useEffect, useState, useRef, type RefObject } from "react";
import { aiSdrConfigSchema, aiSdrReadiness, defaultAiSdrConfig, type AiSdrConfig } from "@/lib/ai-sdr";
import { Button } from "@/components/ui/button";
import { Target as SetupIcon } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { shortDate } from "@/components/sales/use-setup";
import ui from "@/components/sales/setup.module.css";
import { Target } from "./target";
import { Evidence, Senders } from "./resources";
import { PlanCosts, WorkspaceLimits } from "./summary";
import { Review } from "./review";
import type { Overview, Row, Change } from "./types";

type Props = {
  data: Overview;
  filters: RefObject<URLSearchParams>;
  row?: Row;
  busy: boolean;
  disabled: boolean;
  refresh: () => void;
  change: Change;
  open: (id: string) => void;
};
const steps = ["Target", "Senders", "Evidence", "Review"] as const;
type Step = (typeof steps)[number];
function blank(data: Overview): AiSdrConfig {
  return { ...defaultAiSdrConfig(), timezone: data.timezone, knowledgeRevision: data.env.knowledgeRevision };
}

export function Editor({ data, filters, row, busy, disabled, refresh, change, open }: Props) {
  const [tab, setTab] = useState<Step>(row?.plan ? "Review" : "Target");
  const [draft, write] = useState<{ base: number; config: AiSdrConfig }>();
  const [message, notify] = useState("");
  const [failure, fail] = useState("");
  const [saved, setSaved] = useState(0);
  const [confirm, ask] = useState(false);
  const [initial] = useState(() => blank(data));
  const value = draft?.config ?? row?.config ?? initial;
  const archived = value.state === "ARCHIVED";
  const awaiting = saved > (row?.revision ?? 0);
  const editable = data.admin && !archived && (!row || row.editable);
  const locked = !editable || disabled || awaiting;
  const dirty = !!draft && JSON.stringify(value) !== JSON.stringify(row?.config ?? initial);
  const stale = !!draft && !!row && row.revision !== draft.base;
  const staleKnowledge = value.knowledgeRevision !== data.env.knowledgeRevision;
  const parse = aiSdrConfigSchema.safeParse(value);
  const preview = parse.success ? aiSdrReadiness(parse.data, data.env) : null;
  const header = useRef<HTMLElement>(null);
  function choose(next: Step) {
    setTab(next);
    header.current?.scrollIntoView({ block: "start" });
  }
  useEffect(
    () => () => {
      filters.current = new URLSearchParams();
    },
    [filters],
  );
  useEffect(() => {
    const set = (name: string, ids: string[]) => {
      if (ids.length) filters.current.set(name, ids.join(","));
      else filters.current.delete(name);
    };
    set("previewSources", value.sourceIds);
    set("previewSenders", value.mailboxIds);
  }, [filters, value.sourceIds, value.mailboxIds]);
  function edit(patch: Partial<AiSdrConfig>) {
    if (locked) return;
    notify("");
    fail("");
    write({ base: draft?.base ?? row?.revision ?? 0, config: { ...value, ...patch } });
  }
  function search(field: "senderSearch" | "sourceSearch", text: string) {
    if (text) filters.current.set(field, text);
    else filters.current.delete(field);
    refresh();
  }
  const fields = { value, disabled: locked, edit, data, search };

  async function commit(action: "save" | "propose" | "archive" | "restore") {
    if (disabled || !data.admin || awaiting || (stale && action !== "restore")) return;
    fail("");
    notify("");
    if (action === "save" && !parse.success) {
      const issue = parse.error.issues[0];
      fail("Review " + issue.path.join(".") + ". " + issue.message);
      return;
    }
    try {
      const args = row ? { id: row.id, revision: row.revision, action } : { action: "create" };
      const receipt = await change(
        { ...args, ...(action === "save" && { config: parse.data }) },
        row ? "PATCH" : "POST",
      );
      playIconSound(SetupIcon);
      write(undefined);
      ask(false);
      if (!row) {
        open(receipt.id);
        return;
      }
      setSaved(receipt.revision);
      notify(
        {
          save: "Saved",
          propose: "Research plan submitted for review",
          archive: "Archived",
          restore: "Restored",
        }[action] +
          ". Revision " +
          receipt.revision +
          ".",
      );
      if (action === "propose") choose("Review");
    } catch (e) {
      fail((e as Error).message);
    }
  }
  const saveDisabled = locked || (!!row && !dirty) || stale || staleKnowledge;
  return (
    <>
      <header ref={header} className={ui.bar}>
        <div className={ui.compact}>
          <div>
            <Link href="/ai-sdr">All setups</Link>
            {row && (
              <span className={ui.meta}>
                {" "}
                / Revision {row.revision}
                {archived ? " · Archived" : ""}
              </span>
            )}
          </div>
          <h1>{row?.config.name ?? "New setup"}</h1>
        </div>
        <div className={ui.tools}>
          <Button variant="outline" size="sm" onClick={refresh} disabled={busy}>
            Refresh
          </Button>
          {editable && (
            <Button size="sm" onClick={() => void commit("save")} disabled={saveDisabled}>
              {busy ? "Saving..." : row ? "Save changes" : "Create setup"}
            </Button>
          )}
        </div>
      </header>
      <nav aria-label="Setup sections" className={ui.tabs}>
        {steps.map((s) => (
          <Button
            type="button"
            size="sm"
            key={s}
            aria-pressed={tab === s}
            disabled={busy}
            variant={s === tab ? "secondary" : "ghost"}
            onClick={() => choose(s)}
          >
            {s}
          </Button>
        ))}
      </nav>
      {stale && (
        <div className={ui.message + " " + ui.row} role="alert">
          This setup changed. Copy any edits you need before loading the latest version.
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              write(undefined);
              fail("");
            }}
          >
            Load saved setup
          </Button>
        </div>
      )}
      {staleKnowledge && (
        <div className={ui.message + " " + ui.tools} role="alert">
          The brief or its evidence changed.
          <Button size="sm" variant="outline" onClick={() => choose("Evidence")}>
            Review evidence
          </Button>
        </div>
      )}
      {failure && (
        <div role="alert" className={ui.error + " " + ui.message}>
          {failure}
        </div>
      )}
      {message && (
        <div role="status" className={ui.message}>
          {message}
        </div>
      )}
      <div className={ui.split}>
        <div className={ui.stack}>
          {row && !row.editable && row.plan && (
            <div className={ui.compact}>
              <p>
                Setup locked while the linked research plan is {row.plan.status}. Close or finish the plan to
                edit.
              </p>
              <div>
                <Link href={"/autopilot?plan=" + row.plan.id}>Open research plan</Link>
              </div>
            </div>
          )}
          {tab === "Target" && <Target {...fields} />}
          {tab === "Senders" && <Senders {...fields} />}
          {tab === "Evidence" && <Evidence {...fields} />}
          {tab === "Review" && (
            <Review
              row={row}
              data={data}
              view={preview}
              config={value}
              dirty={dirty}
              disabled={locked || stale}
              submit={() => void commit("propose")}
            />
          )}
          {tab !== "Review" && (
            <div className={ui.tools + " " + ui.tail}>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => choose(steps[steps.indexOf(tab) + 1])}
              >
                Next, {steps[steps.indexOf(tab) + 1].toLowerCase()}
              </Button>
              {dirty && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    write(undefined);
                    fail("");
                    notify("");
                  }}
                >
                  Discard edits
                </Button>
              )}
            </div>
          )}
        </div>
        <aside className={ui.stack + " " + ui.aside}>
          {preview ? (
            <PlanCosts readiness={preview} />
          ) : (
            <p role="alert">
              Check {parse.error?.issues[0]?.path.join(".")}. {parse.error?.issues[0]?.message}
            </p>
          )}
          <div className={ui.tail}>
            <WorkspaceLimits data={data} />
          </div>
          {row && (
            <div className={ui.tail + " " + ui.compact}>
              <small>Saved {shortDate(row.updatedAt)}</small>
              {!data.admin && <p>Only admins can change a setup.</p>}
              {data.admin && row.editable && !dirty && (
                <div className={ui.tools}>
                  {archived ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || awaiting}
                      onClick={() => void commit("restore")}
                    >
                      Restore setup
                    </Button>
                  ) : confirm ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || awaiting}
                        onClick={() => void commit("archive")}
                      >
                        Confirm archive
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => ask(false)}>
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" variant="outline" disabled={busy || awaiting} onClick={() => ask(true)}>
                      Archive setup
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
