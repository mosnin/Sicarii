"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useWorkspaceMarker } from "@/components/dashboard/account-controls";
import { setupRequest, shortDate, useSetupData } from "@/components/sales/use-setup";
import ui from "@/components/sales/setup.module.css";
import { usd } from "@/lib/sales/amount";
import { Editor } from "./editor";
import { WorkspaceLimits } from "./summary";
import { Check } from "./controls";
import { target, type Overview, type Row, type Capacity, type Receipt } from "./types";

type Picked = { id: string; revision: number; name: string };

export function SalesDevelopment({ stream }: { stream: boolean }) {
  const marker = useWorkspaceMarker();
  return <Work key={marker} stream={stream} />;
}
function Work({ stream }: { stream: boolean }) {
  const search = useSearchParams();
  const id = search.get("id");
  const isNew = search.get("new") === "1" && !id;
  const archived = search.get("archived") === "true";
  const before = search.get("before");
  const query = id
    ? new URLSearchParams({ id }).toString()
    : isNew
      ? "take=1"
      : new URLSearchParams({
          ...(archived && { archived: "true" }),
          ...(before && { before }),
        }).toString();
  const { data, problem, busy, change, marker, refresh, filters } = useSetupData<Overview>(
    "/api/ai-sdr",
    query,
    stream,
  );
  const [picked, select] = useState<Picked[]>([]);
  const [result, report] = useState<Capacity>();
  const [modeling, start] = useState(false);
  const [error, fail] = useState("");
  function navigate(filter: string, replace = false) {
    const path = "/ai-sdr" + (filter ? "?" + filter : "");
    if (replace) window.history.replaceState(null, "", path);
    else window.history.pushState(null, "", path);
  }
  function toggle(row: Row, enabled: boolean) {
    const next = picked.filter((p) => p.id !== row.id);
    if (enabled) next.push({ id: row.id, revision: row.revision, name: row.config.name });
    select(next);
    report(undefined);
    fail("");
  }
  function clear() {
    select([]);
    report(undefined);
    fail("");
  }
  async function simulate() {
    if (modeling || !picked.length) return;
    start(true);
    report(undefined);
    fail("");
    try {
      const body = JSON.stringify({ setups: picked.map(({ id, revision }) => ({ id, revision })) });
      report(await setupRequest<Capacity>("/api/ai-sdr/simulate", marker, { method: "POST", body }));
    } catch (e) {
      fail((e as Error).message);
      refresh();
    } finally {
      start(false);
    }
  }
  const editor = id || isNew;
  return (
    <div className={ui.page}>
      {problem && (
        <div role="alert" className={ui.message + " " + ui.row}>
          <span>{problem}</span>
          <div className={ui.tools}>
            <Button size="sm" variant="outline" onClick={refresh}>
              Retry
            </Button>
            <Link href="/ai-sdr">All setups</Link>
          </div>
        </div>
      )}
      {!data && !problem && <p role="status">Loading setups...</p>}
      {data && editor && (
        <>
          {isNew && !data.admin ? (
            <p>
              A workspace admin can create setups. <Link href="/ai-sdr">All setups</Link>
            </p>
          ) : (
            <Editor
              key={id ?? "new"}
              row={id ? data.items[0] : undefined}
              data={data}
              refresh={refresh}
              filters={filters}
              busy={busy}
              disabled={busy || !!problem}
              change={(args, method) => change<Receipt>(args, method)}
              open={(id) => {
                clear();
                navigate("id=" + id, true);
              }}
            />
          )}
        </>
      )}
      {data && !editor && (
        <>
          <header className={ui.bar}>
            <h1 className="sr-only">AI SDR</h1>
            <nav aria-label="Sales development" className={ui.tools}>
              <Button
                size="sm"
                disabled={modeling}
                aria-pressed={!archived}
                variant={archived ? "ghost" : "secondary"}
                onClick={() => navigate("")}
              >
                Setups
              </Button>
              <Button
                size="sm"
                disabled={modeling}
                aria-pressed={archived}
                variant={archived ? "secondary" : "ghost"}
                onClick={() => navigate("archived=true")}
              >
                Archived
              </Button>
            </nav>
            <div className={ui.tools}>
              <Button size="sm" variant="outline" disabled={modeling} onClick={refresh}>
                Refresh
              </Button>
              {data.admin && (
                <Button size="sm" disabled={modeling || !!problem} onClick={() => navigate("new=1")}>
                  New setup
                </Button>
              )}
            </div>
          </header>
          <div className={ui.split}>
            <section className={ui.stack}>
              <div>
                <h2>{archived ? "Archived setups" : "Sales development setups"}</h2>
                {!archived && (
                  <p>
                    Choose setups to model how they share inbox capacity. Each research plan needs separate
                    approval.
                  </p>
                )}
              </div>
              {!archived && picked.length > 0 && (
                <div className={ui.stack}>
                  <div className={ui.tools}>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={modeling || !!problem}
                      onClick={() => void simulate()}
                    >
                      Compare capacity ({picked.length})
                    </Button>
                    <Button size="sm" variant="ghost" disabled={modeling} onClick={clear}>
                      Clear selection
                    </Button>
                  </div>
                  {before && <p>{picked.map((item) => item.name).join(", ")}</p>}
                  {modeling && <p role="status">Calculating available capacity...</p>}
                  {error && (
                    <p className={ui.error} role="alert">
                      {error} Clear the selection and choose current setups.
                    </p>
                  )}
                  {result && <Simulation result={result} />}
                </div>
              )}
              <ul className={ui.list}>
                {data.items.map((row) => {
                  const item = picked.find((p) => p.id === row.id);
                  return (
                    <li key={row.id} className={ui.compact}>
                      <div className={ui.row}>
                        <strong>
                          <Link href={"/ai-sdr?id=" + row.id}>{row.config.name}</Link>
                        </strong>
                        <span className={ui.meta}>
                          Revision {row.revision} · {row.plan?.status ?? (archived ? "Archived" : "Draft")}
                        </span>
                      </div>
                      <p>
                        {target(row.config)} ·{" "}
                        {row.readiness.cost
                          ? usd(row.readiness.cost.lifetimeMicros) + " maximum"
                          : "Target incomplete"}
                      </p>
                      <div className={ui.row}>
                        {!archived && (
                          <Check
                            label={"Compare " + row.config.name}
                            checked={!!item}
                            disabled={modeling || (!item && picked.length >= 64)}
                            onChange={(value) => toggle(row, value)}
                          />
                        )}
                        {item && item.revision !== row.revision && (
                          <span className={ui.meta}>Selection out of date</span>
                        )}
                        <span className={ui.meta}>
                          {archived
                            ? "Archived"
                            : row.readiness.room + " of " + row.config.dailySendLimit + " available"}{" "}
                          · {shortDate(row.updatedAt)}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {!data.items.length && (
                <section className={ui.line + " " + ui.compact}>
                  <strong>
                    {before ? "No older setups" : archived ? "No archived setups" : "No setups yet"}
                  </strong>
                  {!before && !archived && (
                    <p>
                      {data.admin
                        ? "Start with a company or industry, define the research budget, then review senders and evidence. You can save an incomplete draft."
                        : "A workspace admin can create the first setup."}
                    </p>
                  )}
                </section>
              )}
              <div className={ui.tools}>
                {before && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={modeling}
                    onClick={() => navigate(archived ? "archived=true" : "")}
                  >
                    Newest
                  </Button>
                )}
                {data.next && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={modeling}
                    onClick={() => navigate((archived ? "archived=true&" : "") + "before=" + data.next)}
                  >
                    Older setups
                  </Button>
                )}
              </div>
            </section>
            <aside className={ui.stack + " " + ui.aside}>
              <WorkspaceLimits data={data} />
              <div className={ui.compact + " " + ui.tail}>
                <h2>Review</h2>
                <Link href="/knowledge">Brief and evidence</Link>
                <Link href="/settings?tab=inboxes">Inboxes and warmup</Link>
                <Link href="/autopilot">Research plans</Link>
                <Link href="/sales">Projects and tasks</Link>
              </div>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}

function Simulation({ result: r }: { result: Capacity }) {
  return (
    <section className={ui.compact + " " + ui.tail} aria-label="Capacity results">
      <h2 role="status">
        {r.allocated} of {r.target} planned sends available
      </h2>
      <p>
        {r.gap} unfilled. Comparing each setup separately would overcount {r.overlap} slots. This models daily
        limits without reserving or sending.
      </p>
      {r.paused && <p>Workspace sending is paused.</p>}
      {r.pending && <p>Reply processing is pending.</p>}
      {!r.hasFooter && <p>The sender footer is incomplete.</p>}
      <dl className={ui.facts}>
        {r.rows.map((s) => (
          <div className="contents" key={s.id}>
            <dt>
              {s.name} · Revision {s.revision}
            </dt>
            <dd>
              {s.allocated} of {s.target}
            </dd>
          </div>
        ))}
      </dl>
      <p>Point-in-time estimate at {shortDate(r.checkedAt)}. Run again after any setup or inbox change.</p>
    </section>
  );
}
