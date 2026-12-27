"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArrowSync, ChevronLeft, ChevronRight, Search } from "@/components/jiggicons";
import { useLiveVersion } from "@/components/dashboard/use-live-version";
import type { ReviewPage } from "@/lib/outreach/review-queue";
import { views, type View } from "@/lib/outreach/review-query";
import { useReport } from "./outcomes/reads";
import { SendingBar } from "./sending-bar";
import type { SendingSnapshot } from "./sending-bar-data";
import { OutboxQueue } from "./outbox-queue";
import { plural } from "./outbox-format";
import s from "./review.module.css";

type Data = { page: ReviewPage; snapshot: SendingSnapshot };
type Props = { marker: string; focus?: string; stream: boolean; admin: boolean; initial: Data };
const labels: Record<View, string> = {
  open: "Open",
  waiting: "Waiting",
  held: "Held",
  scheduled: "Scheduled",
  failed: "Check delivery",
  today: "Sent today",
  sent: "All sent",
  history: "CRM pending",
  closed: "Closed",
};
function same(a: ReviewPage, b: ReviewPage) {
  return (
    a.count === b.count &&
    a.rows.length === b.rows.length &&
    a.rows.every((r, i) => r.review.proof === b.rows[i].review.proof)
  );
}
export function ReviewDesk({ marker, focus, stream, admin, initial }: Props) {
  const [view, select] = useState<View>(initial.page.view);
  const [query, setQuery] = useState("");
  const [search, find] = useState("");
  const [stack, paginate] = useState<string[]>([]);
  const [pin, freeze] = useState<ReviewPage>();
  const [epoch, reset] = useState(0);
  const [editing, protectEdits] = useState(false);
  const { version, refresh } = useLiveVersion(stream, 8000);
  const cursor = stack.at(-1);
  const request = focus ? { focus } : { view, search: search || undefined, cursor };
  const {
    value: incoming,
    busy,
    wait,
    error,
  } = useReport<Data>(marker, version, "/api/outreach/outbox/review", request, initial);
  const snapshot = incoming?.snapshot ?? initial.snapshot;
  const page = pin ?? incoming?.page;
  const stale = !!(pin && incoming && !same(pin, incoming.page));
  function leave() {
    freeze(undefined);
    protectEdits(false);
    reset((x) => x + 1);
  }
  function replace(view: View, term: string) {
    leave();
    select(view);
    find(term);
    setQuery(term);
    paginate([]);
    refresh();
  }
  function move(next?: string) {
    leave();
    paginate((old) => (next ? [...old, next] : old.slice(0, -1)));
    refresh();
  }
  return (
    <div className={s.desk}>
      <h1 className="sr-only">Outbox</h1>
      <SendingBar snapshot={snapshot} admin={admin} refresh={refresh} pending={!incoming} />
      <div className={s.tools}>
        {focus ? (
          <Button variant="outline" size="sm" asChild>
            <Link href="/outbox">
              <ChevronLeft className="size-4" />
              All messages
            </Link>
          </Button>
        ) : (
          <>
            <nav aria-label="Outbox views" className={s.views}>
              {views.map((v) => (
                <Button
                  type="button"
                  key={v}
                  variant="ghost"
                  size="sm"
                  aria-pressed={v === view}
                  disabled={editing}
                  onClick={() => replace(v, search)}
                >
                  {labels[v]}
                </Button>
              ))}
            </nav>
            <form
              className={s.search}
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                if (!editing) replace(view, query.trim());
              }}
            >
              <Input
                type="search"
                maxLength={120}
                value={query}
                disabled={editing}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search outbox"
                aria-label="Search recipients, companies and subjects"
              />
              <Button
                size="sm"
                variant="outline"
                type="submit"
                disabled={editing}
                aria-label="Search messages"
              >
                <Search className="size-4" />
              </Button>
              {search && (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={editing}
                  onClick={() => replace(view, "")}
                >
                  Clear
                </Button>
              )}
            </form>
          </>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={refresh}
          aria-label="Refresh outbox"
          title="Refresh outbox"
        >
          <ArrowSync className="size-4" />
        </Button>
      </div>
      {error && (
        <div role="alert" className={s.update}>
          <span>{error}</span>
          <Button size="sm" variant="outline" disabled={editing} onClick={() => replace(view, search)}>
            Reload queue
          </Button>
        </div>
      )}
      {stale && (
        <div role="status" className={s.update}>
          <span>
            {editing
              ? "The queue changed. Your edits are still here."
              : "The queue changed. You are reviewing the earlier version."}
          </span>
          <Button size="sm" variant="outline" onClick={leave}>
            {editing ? "Discard edits and reload" : "Load changes"}
          </Button>
        </div>
      )}
      {!page && !error && (
        <p className={s.status} role="status">
          {wait ? "Waiting to reconnect" : "Loading messages"}
        </p>
      )}
      {page && (
        <>
          <OutboxQueue
            key={epoch}
            rows={page.rows}
            focusId={focus ?? null}
            autopilot={snapshot.autopilot}
            pending={busy}
            filtered={!!focus || !!search || view !== "open" || !!cursor}
            blocked={!!error}
            refresh={() => {
              freeze(undefined);
              protectEdits(false);
              refresh();
            }}
            onPin={(locked, writing) => {
              freeze(locked ? page : undefined);
              protectEdits(writing);
            }}
            stale={stale}
          />
          {!focus && (
            <div className={s.bottom}>
              <span className={s.status}>
                {plural(page.count, "message")} · Page {stack.length + 1}
              </span>
              <div className={s.nav}>
                {stack.length > 1 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={editing || busy}
                    onClick={() => replace(view, search)}
                  >
                    First
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={editing || busy || !cursor}
                  onClick={() => move()}
                >
                  <ChevronLeft className="size-4" />
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={editing || busy || !page.next}
                  onClick={() => move(page.next ?? undefined)}
                >
                  Next
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
