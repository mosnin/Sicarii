"use client";

/**
 * The calendar: meetings and the sends waiting for their time, in a week or
 * month grid built on plain CSS grid (no calendar library). Meetings are the
 * solid items; scheduled emails and sequence steps are the lighter ones.
 * Times are the browser's local time. The range lives in the URL
 * (?view=week|month&date=YYYY-MM-DD) so a view can be linked.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Add, ChevronLeft, ChevronRight, SpinnerArc } from "@/components/jiggicons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { api, ErrorLine } from "./inbound-shared";
import { MeetingDialog, type MeetingItem } from "./calendar-meeting-dialog";

export type ScheduledSend =
  | { type: "email"; id: string; at: string; kind: string; subject: string; to: string; campaignId: string | null; contact: { id: string; name: string | null; company: string | null } | null }
  | { type: "sequence_step"; id: string; at: string; step: number; campaignId: string; campaignName: string; contact: { id: string; name: string | null; company: string | null } | null };

type View = "week" | "month";
const HOUR_PX = 44;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/* ------------------------------ Date helpers ----------------------------- */

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7)); // Monday
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function parseYmd(s: string | null | undefined): Date | null {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}
const fmtTime = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function rangeFor(view: View, anchor: Date): { from: Date; to: Date; days: Date[] } {
  if (view === "week") {
    const from = startOfWeek(anchor);
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    return { from, to: addDays(from, 7), days };
  }
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const from = startOfWeek(first);
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  const to = addDays(startOfWeek(last), 7);
  const n = Math.round((to.getTime() - from.getTime()) / 86_400_000);
  return { from, to, days: Array.from({ length: n }, (_, i) => addDays(from, i)) };
}

function title(view: View, anchor: Date, days: Date[]): string {
  if (view === "month") return anchor.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const a = days[0];
  const b = days[6];
  const sameMonth = a.getMonth() === b.getMonth();
  const left = a.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const right = b.toLocaleDateString(undefined, sameMonth ? { day: "numeric" } : { month: "short", day: "numeric" });
  return `${left} - ${right}, ${b.getFullYear()}`;
}

function sendLabel(s: ScheduledSend): string {
  const who = s.contact?.name || (s.type === "email" ? s.to : "someone");
  return s.type === "email" ? `${s.subject} to ${who}` : `${s.campaignName} step ${s.step + 1} to ${who}`;
}

/** Lay overlapping meetings in side-by-side lanes for one day. */
function lanes(items: MeetingItem[]): Map<string, { lane: number; of: number }> {
  const out = new Map<string, { lane: number; of: number }>();
  const sorted = [...items].sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt));
  let group: { id: string; end: number; lane: number }[] = [];
  let groupEnd = 0;
  const flush = () => {
    const of = Math.max(1, ...group.map((g) => g.lane + 1));
    for (const g of group) out.set(g.id, { lane: g.lane, of });
    group = [];
  };
  for (const m of sorted) {
    const s = +new Date(m.startsAt);
    const e = m.endsAt ? +new Date(m.endsAt) : s + 30 * 60_000;
    if (group.length && s >= groupEnd) flush();
    const used = new Set(group.filter((g) => g.end > s).map((g) => g.lane));
    let lane = 0;
    while (used.has(lane)) lane++;
    group.push({ id: m.id, end: e, lane });
    groupEnd = Math.max(groupEnd, e);
  }
  if (group.length) flush();
  return out;
}

/* -------------------------------- Component ------------------------------ */

export function CalendarView({ initialView, initialDate }: { initialView: View; initialDate: string | null }) {
  const [view, setView] = useState<View>(initialView);
  const [anchor, setAnchor] = useState<Date>(() => parseYmd(initialDate) ?? startOfDay(new Date()));
  const [meetings, setMeetings] = useState<MeetingItem[]>([]);
  const [sends, setSends] = useState<ScheduledSend[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<MeetingItem | null>(null);
  const [adding, setAdding] = useState<Date | null>(null);
  const [today] = useState<Date | null>(() => startOfDay(new Date()));

  const { from, to, days } = useMemo(() => rangeFor(view, anchor), [view, anchor]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const d = await api<{ meetings: MeetingItem[]; scheduledSends: ScheduledSend[] }>(
        `/api/meetings?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
      );
      setMeetings(d.meetings);
      setSends(d.scheduledSends);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => {
    // Fetching the feed for the visible range is syncing with the server.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const url = new URL(window.location.href);
    url.searchParams.set("view", view);
    url.searchParams.set("date", ymd(anchor));
    window.history.replaceState(null, "", url.toString());
  }, [load, view, anchor]);

  const move = (dir: -1 | 1) =>
    setAnchor((a) => (view === "week" ? addDays(a, 7 * dir) : new Date(a.getFullYear(), a.getMonth() + dir, 1)));

  const byDay = useMemo(() => {
    const m = new Map<string, { meetings: MeetingItem[]; sends: ScheduledSend[] }>();
    for (const d of days) m.set(ymd(d), { meetings: [], sends: [] });
    for (const x of meetings) m.get(ymd(new Date(x.startsAt)))?.meetings.push(x);
    for (const s of sends) m.get(ymd(new Date(s.at)))?.sends.push(s);
    return m;
  }, [days, meetings, sends]);

  const empty = !loading && !error && meetings.length === 0 && sends.length === 0;

  return (
    <div className="space-y-3 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button size="sm" variant="outline" onClick={() => setAnchor(startOfDay(new Date()))}>
            Today
          </Button>
          <Button size="icon-sm" variant="ghost" onClick={() => move(-1)} aria-label={view === "week" ? "Previous week" : "Previous month"}>
            <ChevronLeft className="size-4" />
          </Button>
          <Button size="icon-sm" variant="ghost" onClick={() => move(1)} aria-label={view === "week" ? "Next week" : "Next month"}>
            <ChevronRight className="size-4" />
          </Button>
          <h2 className="ml-1 text-sm font-semibold text-foreground" aria-live="polite">
            {title(view, anchor, days)}
          </h2>
          {loading ? <SpinnerArc animate="none" className="ml-1 size-4 animate-spin text-fg-tertiary" aria-label="Loading" /> : null}
        </div>
        <div className="flex items-center gap-2">
          <div role="group" aria-label="Calendar view" className="flex rounded-[4px] border border-border p-0.5">
            {(["week", "month"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={cn(
                  "h-6 rounded-[3px] px-2.5 text-sm capitalize transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-primary/15",
                  view === v ? "bg-pressed font-medium text-foreground" : "text-fg-tertiary hover:text-foreground",
                )}
              >
                {v}
              </button>
            ))}
          </div>
          <Button size="sm" onClick={() => setAdding(new Date())}>
            <Add className="size-4" /> Add meeting
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-fg-tertiary">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 rounded-[2px] border-l-2 border-primary bg-primary-soft" /> Meetings
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 rounded-[2px] border border-dashed border-border-strong" /> Scheduled sends
        </span>
        {empty ? <span>Nothing booked or scheduled in this range.</span> : null}
      </div>

      <ErrorLine message={error} />

      {view === "week" ? (
        <WeekGrid days={days} byDay={byDay} today={today} onOpen={setEditing} onAdd={setAdding} />
      ) : (
        <MonthGrid
          days={days}
          month={anchor.getMonth()}
          byDay={byDay}
          today={today}
          onOpen={setEditing}
          onDay={(d) => {
            setAnchor(d);
            setView("week");
          }}
        />
      )}

      {empty ? (
        <p className="text-sm text-fg-tertiary">
          Meetings show up here when you add one, when Scalar reads a booking in a reply, or when an agent records one. Approved emails waiting for their time show here too.
        </p>
      ) : null}

      <MeetingDialog
        meeting={editing}
        defaultStart={adding}
        open={!!editing || !!adding}
        onOpenChange={(o) => {
          if (!o) {
            setEditing(null);
            setAdding(null);
          }
        }}
        onSaved={load}
      />
    </div>
  );
}

type DayBucket = { meetings: MeetingItem[]; sends: ScheduledSend[] };

function WeekGrid({
  days,
  byDay,
  today,
  onOpen,
  onAdd,
}: {
  days: Date[];
  byDay: Map<string, DayBucket>;
  today: Date | null;
  onOpen: (m: MeetingItem) => void;
  onAdd: (d: Date) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = HOUR_PX * 7.5;
  }, []);
  const hours = Array.from({ length: 24 }, (_, h) => h);

  return (
    <>
      {/* Phone: a day by day agenda. */}
      <div className="space-y-3 sm:hidden">
        {days.map((d) => {
          const b = byDay.get(ymd(d));
          const items = [
            ...(b?.meetings ?? []).map((m) => ({ at: new Date(m.startsAt), node: <MeetingChip key={m.id} m={m} onOpen={onOpen} /> })),
            ...(b?.sends ?? []).map((s) => ({ at: new Date(s.at), node: <SendChip key={`${s.type}-${s.id}`} s={s} /> })),
          ].sort((x, y) => +x.at - +y.at);
          return (
            <section key={ymd(d)} className="rounded-[8px] border border-border">
              <header className="flex h-9 items-center justify-between border-b border-border px-3">
                <h3 className={cn("text-sm font-medium", today && sameDay(d, today) ? "text-primary" : "text-foreground")}>
                  {d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}
                </h3>
                <Button size="icon-xs" variant="ghost" onClick={() => onAdd(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10))} aria-label="Add a meeting this day">
                  <Add className="size-3.5" />
                </Button>
              </header>
              <div className="space-y-1 p-2">
                {items.length ? items.map((i) => i.node) : <p className="px-1 text-xs text-fg-light">Nothing</p>}
              </div>
            </section>
          );
        })}
      </div>

      {/* From 640px: an hour grid. */}
      <div className="hidden overflow-hidden rounded-[8px] border border-border sm:block">
        <div className="grid grid-cols-[48px_repeat(7,minmax(0,1fr))] border-b border-border">
          <div />
          {days.map((d) => {
            const isToday = today && sameDay(d, today);
            const b = byDay.get(ymd(d));
            return (
              <div key={ymd(d)} className="border-l border-border px-2 py-1.5">
                <p className={cn("text-xs", isToday ? "font-medium text-primary" : "text-fg-tertiary")}>{WEEKDAYS[(d.getDay() + 6) % 7]}</p>
                <p className={cn("text-sm font-semibold tabular-nums", isToday ? "text-primary" : "text-foreground")}>{d.getDate()}</p>
                {b && b.sends.length > 0 ? <p className="truncate text-[11px] text-fg-light">{b.sends.length} scheduled</p> : null}
              </div>
            );
          })}
        </div>
        <div ref={scroller} className="max-h-[600px] overflow-y-auto">
          <div className="relative grid grid-cols-[48px_repeat(7,minmax(0,1fr))]" style={{ height: HOUR_PX * 24 }}>
            <div className="relative">
              {hours.map((h) => (
                <span key={h} className="absolute right-1.5 -translate-y-1/2 text-[11px] tabular-nums text-fg-light" style={{ top: h * HOUR_PX }}>
                  {h === 0 ? "" : new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" })}
                </span>
              ))}
            </div>
            {days.map((d) => {
              const b = byDay.get(ymd(d)) ?? { meetings: [], sends: [] };
              const lay = lanes(b.meetings);
              return (
                <div key={ymd(d)} className="relative border-l border-border">
                  {hours.map((h) => (
                    <button
                      key={h}
                      type="button"
                      tabIndex={-1}
                      aria-hidden="true"
                      onClick={() => onAdd(new Date(d.getFullYear(), d.getMonth(), d.getDate(), h))}
                      className="absolute inset-x-0 border-t border-border-light hover:bg-hover"
                      style={{ top: h * HOUR_PX, height: HOUR_PX }}
                    />
                  ))}
                  {b.sends.map((s) => {
                    const at = new Date(s.at);
                    const top = (at.getHours() + at.getMinutes() / 60) * HOUR_PX;
                    return (
                      <div key={`${s.type}-${s.id}`} className="absolute inset-x-0.5 z-10" style={{ top }}>
                        <SendChip s={s} compact />
                      </div>
                    );
                  })}
                  {b.meetings.map((m) => {
                    const s = new Date(m.startsAt);
                    const e = m.endsAt ? new Date(m.endsAt) : new Date(s.getTime() + 30 * 60_000);
                    const top = (s.getHours() + s.getMinutes() / 60) * HOUR_PX;
                    const endH = sameDay(s, e) ? e.getHours() + e.getMinutes() / 60 : 24;
                    const height = Math.max(22, (endH - (s.getHours() + s.getMinutes() / 60)) * HOUR_PX - 2);
                    const l = lay.get(m.id) ?? { lane: 0, of: 1 };
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onOpen(m)}
                        className="absolute z-20 overflow-hidden rounded-[4px] border-l-2 border-primary bg-primary-soft px-1.5 py-0.5 text-left text-xs text-foreground ring-2 ring-background hover:brightness-[0.98] focus-visible:outline-none focus-visible:ring-primary"
                        style={{ top: top + 1, height, left: `calc(${(l.lane / l.of) * 100}% + 2px)`, width: `calc(${100 / l.of}% - 4px)` }}
                        title={`${m.title}, ${fmtTime(s)}`}
                      >
                        <span className="block truncate font-medium">{m.title}</span>
                        <span className="block truncate text-fg-tertiary">
                          {fmtTime(s)}
                          {m.contact?.name ? ` · ${m.contact.name}` : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}

function MonthGrid({
  days,
  month,
  byDay,
  today,
  onOpen,
  onDay,
}: {
  days: Date[];
  month: number;
  byDay: Map<string, DayBucket>;
  today: Date | null;
  onOpen: (m: MeetingItem) => void;
  onDay: (d: Date) => void;
}) {
  return (
    <div className="overflow-hidden rounded-[8px] border border-border">
      <div className="grid grid-cols-7 border-b border-border">
        {WEEKDAYS.map((w) => (
          <div key={w} className="px-1.5 py-1 text-xs text-fg-tertiary sm:px-2">
            {w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d, i) => {
          const b = byDay.get(ymd(d)) ?? { meetings: [], sends: [] };
          const inMonth = d.getMonth() === month;
          const isToday = today && sameDay(d, today);
          const shownMeetings = b.meetings.slice(0, 3);
          const more = b.meetings.length - shownMeetings.length;
          return (
            <div
              key={ymd(d)}
              className={cn("min-h-20 border-border p-1 sm:min-h-28 sm:p-1.5", i % 7 !== 0 && "border-l", i >= 7 && "border-t", !inMonth && "bg-surface")}
            >
              <button
                type="button"
                onClick={() => onDay(d)}
                aria-label={`Open the week of ${d.toLocaleDateString(undefined, { month: "long", day: "numeric" })}`}
                className={cn(
                  "mb-1 inline-flex h-5 min-w-5 items-center justify-center rounded-[4px] px-1 text-xs tabular-nums hover:bg-hover focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-primary/15",
                  isToday ? "bg-primary font-semibold text-primary-foreground" : inMonth ? "text-foreground" : "text-fg-light",
                )}
              >
                {d.getDate()}
              </button>
              <div className="space-y-0.5">
                {shownMeetings.map((m) => (
                  <MeetingChip key={m.id} m={m} onOpen={onOpen} dense />
                ))}
                {more > 0 ? (
                  <button type="button" onClick={() => onDay(d)} className="block text-[11px] text-fg-tertiary hover:text-foreground">
                    {more} more
                  </button>
                ) : null}
                {b.sends.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => onDay(d)}
                    title={b.sends.map(sendLabel).join("\n")}
                    className="block w-full truncate rounded-[4px] border border-dashed border-border-strong px-1 text-left text-[11px] text-fg-tertiary hover:bg-hover"
                  >
                    {b.sends.length} <span className="max-sm:hidden">scheduled</span>
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MeetingChip({ m, onOpen, dense }: { m: MeetingItem; onOpen: (m: MeetingItem) => void; dense?: boolean }) {
  const s = new Date(m.startsAt);
  return (
    <button
      type="button"
      onClick={() => onOpen(m)}
      title={`${m.title}, ${fmtTime(s)}`}
      className={cn(
        "block w-full truncate rounded-[4px] border-l-2 border-primary bg-primary-soft text-left text-foreground hover:brightness-[0.98] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-primary/20",
        dense ? "px-1 text-[11px] leading-[18px]" : "px-2 py-1 text-sm",
      )}
    >
      <span className={cn("tabular-nums text-fg-tertiary", dense && "max-sm:hidden")}>{fmtTime(s)} </span>
      <span className="font-medium">{m.title}</span>
      {!dense && m.contact?.name ? <span className="text-fg-tertiary"> · {m.contact.name}</span> : null}
    </button>
  );
}

function SendChip({ s, compact }: { s: ScheduledSend; compact?: boolean }) {
  const at = new Date(s.at);
  const label = sendLabel(s);
  const inner = (
    <>
      <span className="tabular-nums">{fmtTime(at)}</span> {s.type === "email" ? "Email" : "Sequence step"}
      {!compact ? <span>: {label}</span> : null}
    </>
  );
  const cls = cn(
    "block w-full truncate rounded-[4px] border border-dashed border-border-strong bg-background/80 text-left text-fg-tertiary",
    compact ? "px-1 text-[10px] leading-4" : "px-2 py-1 text-xs",
  );
  if (s.type === "email") {
    return (
      <a href={`/outbox?focus=${s.id}`} title={label} className={cn(cls, "hover:bg-hover hover:text-foreground")}>
        {inner}
      </a>
    );
  }
  return (
    <span title={label} className={cls}>
      {inner}
    </span>
  );
}
