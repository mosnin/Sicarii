"use client";

/**
 * The Numbers page: one read of GET /api/numbers for a range, optionally
 * narrowed to a campaign or an inbox. A sentence first (where things stand),
 * then the four daily series as small multiples (each its own scale, so a
 * busy "found" line never flattens "meetings"), the found-to-won funnel,
 * breakdowns by campaign and by inbox, and credits spent per day.
 * Days are counted in the browser's time zone.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";
import { SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { ChartContainer } from "@/components/ui/chart";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { api, ErrorLine, FilterChips, Panel, selectClass } from "./inbound-shared";

type DayPoint = { day: string; found: number; emailed: number; replied: number; meetings: number };
type FunnelStep = { stage: string; count: number; fromPrevious: number | null; fromTop: number | null };
type Numbers = {
  range: { from: string; to: string; timeZone: string; campaignId: string | null; mailboxId: string | null };
  totals: { found: number; emailed: number; replied: number; meetings: number };
  series: DayPoint[];
  funnel: FunnelStep[];
  byCampaign: { id: string; name: string; status: string; enrolled: number; emailed: number; replied: number; meetings: number; replyRate: number | null }[];
  byMailbox: { id: string; email: string; status: string; emailed: number; replied: number; bounced: number; replyRate: number | null; bounceRate: number | null }[];
  usage: { totalCredits: number; byDay: { day: string; credits: number; byAction: Record<string, number> }[] };
};

type Preset = "7" | "30" | "90" | "custom";
const METRICS: { key: keyof Omit<DayPoint, "day">; label: string }[] = [
  { key: "found", label: "Found" },
  { key: "emailed", label: "Emailed" },
  { key: "replied", label: "Replied" },
  { key: "meetings", label: "Meetings" },
];
const STAGE_LABEL: Record<string, string> = {
  found: "Found",
  verified_email: "Verified email",
  emailed: "Emailed",
  replied: "Replied",
  interested: "Interested",
  meeting: "Meeting",
  won: "Won",
};

const pct = (v: number | null) => (v === null ? "-" : `${Math.round(v * 1000) / 10}%`);
const num = (v: number) => v.toLocaleString();
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const actionLabel = (a: string) => a.replace(/[_.:-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

function localYmd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function NumbersView({ campaigns, mailboxes }: { campaigns: { id: string; name: string }[]; mailboxes: { id: string; email: string }[] }) {
  const [preset, setPreset] = useState<Preset>("30");
  const [customFrom, setCustomFrom] = useState(() => localYmd(new Date(Date.now() - 30 * 86_400_000)));
  const [customTo, setCustomTo] = useState(() => localYmd(new Date()));
  const [campaignId, setCampaignId] = useState("");
  const [mailboxId, setMailboxId] = useState("");
  const [data, setData] = useState<Numbers | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const range = useMemo(() => {
    if (preset !== "custom") {
      const to = new Date();
      // Whole local days: the preset counts today plus the N-1 days before it.
      const from = new Date(to.getFullYear(), to.getMonth(), to.getDate() - (Number(preset) - 1));
      return { from, to, phrase: `in the last ${preset} days` };
    }
    const [fy, fm, fd] = customFrom.split("-").map(Number);
    const [ty, tm, td] = customTo.split("-").map(Number);
    const from = new Date(fy, fm - 1, fd);
    const to = new Date(ty, tm - 1, td + 1);
    return { from, to, phrase: `from ${dayLabel(customFrom)} to ${dayLabel(customTo)}` };
  }, [preset, customFrom, customTo]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (!(range.to > range.from)) throw new Error("The end date has to be after the start date.");
      const qs = new URLSearchParams({ from: range.from.toISOString(), to: range.to.toISOString(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
      if (campaignId) qs.set("campaignId", campaignId);
      if (mailboxId) qs.set("mailboxId", mailboxId);
      setData(await api<Numbers>(`/api/numbers?${qs}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [range, campaignId, mailboxId]);

  useEffect(() => {
    // Fetching the numbers for the chosen range and filters is syncing with the server.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const campaignName = campaigns.find((c) => c.id === campaignId)?.name;
  const mailboxEmail = mailboxes.find((m) => m.id === mailboxId)?.email;

  return (
    <div className="space-y-4 pb-8">
      <div className="flex flex-wrap items-end gap-2">
        <FilterChips
          label="Range"
          value={preset}
          onChange={setPreset}
          options={[
            { value: "7", label: "7 days" },
            { value: "30", label: "30 days" },
            { value: "90", label: "90 days" },
            { value: "custom", label: "Custom" },
          ]}
        />
        {preset === "custom" ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Input type="date" value={customFrom} max={customTo} onChange={(e) => setCustomFrom(e.target.value)} className="w-auto" aria-label="From" />
            <span className="text-sm text-fg-tertiary">to</span>
            <Input type="date" value={customTo} min={customFrom} onChange={(e) => setCustomTo(e.target.value)} className="w-auto" aria-label="To" />
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <select value={campaignId} onChange={(e) => setCampaignId(e.target.value)} className={cn(selectClass, "max-w-52")} aria-label="Campaign">
            <option value="">All campaigns</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select value={mailboxId} onChange={(e) => setMailboxId(e.target.value)} className={cn(selectClass, "max-w-52")} aria-label="Inbox">
            <option value="">All inboxes</option>
            {mailboxes.map((m) => (
              <option key={m.id} value={m.id}>
                {m.email}
              </option>
            ))}
          </select>
        </div>
      </div>

      <ErrorLine message={error} />

      {!data && loading ? (
        <p className="flex items-center gap-2 text-sm text-fg-tertiary">
          <SpinnerArc animate="none" className="size-4 animate-spin" /> Counting...
        </p>
      ) : data ? (
        <div className={cn("space-y-4 transition-opacity", loading && "opacity-60")} aria-busy={loading}>
          <Headline data={data} phrase={range.phrase} scope={[campaignName, mailboxEmail].filter(Boolean).join(", ")} />
          <Tiles data={data} />
          <SeriesPanel series={data.series} />
          <FunnelPanel funnel={data.funnel} />
          <div className="grid min-w-0 gap-4 xl:grid-cols-2">
            <CampaignTable rows={data.byCampaign} />
            <MailboxTable rows={data.byMailbox} />
          </div>
          <UsagePanel usage={data.usage} series={data.series} />
        </div>
      ) : null}
    </div>
  );
}

function Headline({ data, phrase, scope }: { data: Numbers; phrase: string; scope: string }) {
  const { found, emailed, replied, meetings } = data.totals;
  let text: string;
  if (emailed > 0) {
    text = `${plural(replied, "reply", "replies")} from ${plural(emailed, "email")} ${phrase}`;
    if (meetings > 0) text += `, and ${plural(meetings, "meeting")} booked`;
    text += ".";
  } else if (found > 0) {
    text = `Scalar found ${plural(found, "lead")} ${phrase}. No emails went out yet; approve drafts in the Outbox to start.`;
  } else {
    text = `Nothing happened ${phrase}. Find leads in Discover or start a campaign, and the numbers fill in here.`;
  }
  return (
    <p className="text-base text-foreground">
      {text}
      {scope ? <span className="text-fg-tertiary"> Showing {scope}.</span> : null}
    </p>
  );
}

function Tiles({ data }: { data: Numbers }) {
  const { totals } = data;
  const rate = totals.emailed > 0 ? totals.replied / totals.emailed : null;
  const tiles = [
    { label: "Found", value: num(totals.found) },
    { label: "Emailed", value: num(totals.emailed) },
    { label: "Replied", value: num(totals.replied), sub: rate === null ? undefined : `${pct(rate)} of emails` },
    { label: "Meetings", value: num(totals.meetings) },
    { label: "Credits spent", value: num(data.usage.totalCredits) },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {tiles.map((t) => (
        <div key={t.label} className="rounded-2xl border border-border bg-background px-3 py-2.5">
          <p className="twenty-label">{t.label}</p>
          <p className="text-xl font-semibold tabular-nums text-foreground">{t.value}</p>
          {t.sub ? <p className="text-xs text-fg-tertiary">{t.sub}</p> : null}
        </div>
      ))}
    </div>
  );
}

/* --------------------------------- Charts -------------------------------- */

// --chart-1 is the validated series blue (3:1+ on both surfaces, DESIGN.md 6c).
const LINE_CONFIG = { value: { label: "Count", color: "var(--chart-1)" } };

function ChartTip({ active, payload, label, unit, extra }: { active?: boolean; payload?: { value?: number | string }[]; label?: string | number; unit: string; extra?: (day: string) => ReactNode }) {
  if (!active || !payload?.length) return null;
  const v = Number(payload[0].value ?? 0);
  return (
    <div className="rounded-2xl border border-border bg-popover px-2.5 py-1.5 text-xs shadow-lg">
      <p className="text-fg-tertiary">{dayLabel(String(label))}</p>
      <p className="font-medium tabular-nums text-foreground">
        {num(v)} {unit}
      </p>
      {extra ? extra(String(label)) : null}
    </div>
  );
}

function SeriesPanel({ series }: { series: DayPoint[] }) {
  const [table, setTable] = useState(false);
  return (
    <Panel
      title="Per day"
      meta={
        <button type="button" onClick={() => setTable((t) => !t)} className="text-xs text-fg-tertiary underline-offset-2 hover:text-foreground hover:underline">
          {table ? "Show charts" : "Show as table"}
        </button>
      }
    >
      {table ? (
        <div className="max-h-80 overflow-auto">
          <table className="twenty-table">
            <thead>
              <tr>
                <th>Day</th>
                {METRICS.map((m) => (
                  <th key={m.key} className="text-right">
                    {m.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {series.map((p) => (
                <tr key={p.day}>
                  <td>{dayLabel(p.day)}</td>
                  {METRICS.map((m) => (
                    <td key={m.key} className="text-right tabular-nums">
                      {num(p[m.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid gap-px bg-border sm:grid-cols-2">
          {METRICS.map((m) => (
            <div key={m.key} className="bg-background p-3">
              <div className="mb-1 flex items-baseline justify-between">
                <h3 className="text-sm font-medium text-foreground">{m.label}</h3>
                <span className="text-xs tabular-nums text-fg-tertiary">{num(series.reduce((a, p) => a + p[m.key], 0))} total</span>
              </div>
              <ChartContainer config={LINE_CONFIG} className="aspect-auto h-36 w-full">
                <LineChart data={series.map((p) => ({ day: p.day, value: p[m.key] }))} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} strokeDasharray="0" stroke="var(--border)" strokeOpacity={0.6} />
                  <XAxis dataKey="day" tickLine={false} axisLine={false} tickFormatter={dayLabel} minTickGap={28} tickMargin={6} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={36} tickMargin={4} />
                  <Tooltip cursor={{ stroke: "var(--border-strong)" }} content={(p) => <ChartTip {...(p as object)} unit={m.label.toLowerCase()} />} />
                  <Line type="monotone" dataKey="value" stroke="var(--color-value)" strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--background)" }} isAnimationActive={false} />
                </LineChart>
              </ChartContainer>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function FunnelPanel({ funnel }: { funnel: FunnelStep[] }) {
  const max = Math.max(1, ...funnel.map((f) => f.count));
  return (
    <Panel title="Found to won" meta={<span className="text-xs text-fg-tertiary">People with each step in this range</span>}>
      <ol className="space-y-2 p-3">
        {funnel.map((f, i) => (
          <li key={f.stage} className="grid grid-cols-[92px_1fr_84px] items-center gap-2 sm:grid-cols-[120px_1fr_120px]">
            <span className="truncate text-sm text-fg-secondary">{STAGE_LABEL[f.stage] ?? f.stage}</span>
            <span className="relative h-5 rounded-lg bg-surface-2" title={`${STAGE_LABEL[f.stage] ?? f.stage}: ${num(f.count)}`}>
              <span className="absolute inset-y-0 left-0 rounded-lg bg-chart-1" style={{ width: f.count > 0 ? `max(${(f.count / max) * 100}%, 4px)` : 0 }} />
            </span>
            <span className="text-right text-sm tabular-nums">
              <span className="font-medium text-foreground">{num(f.count)}</span>
              {i > 0 ? <span className="ml-1.5 text-xs text-fg-tertiary">{pct(f.fromPrevious)}</span> : null}
            </span>
          </li>
        ))}
      </ol>
      <p className="border-t border-border px-3 py-2 text-xs text-fg-tertiary">
        The percentage is the step from the line above. Each step counts this period&apos;s activity, so a step can be larger than the one before it when earlier steps happened before the range.
      </p>
    </Panel>
  );
}

function statusBadge(s: string) {
  const v = s.toUpperCase();
  if (v === "ACTIVE") return <Badge variant="success">Active</Badge>;
  if (v === "PAUSED") return <Badge variant="warning">Paused</Badge>;
  if (v === "DRAFT") return <Badge variant="secondary">Draft</Badge>;
  if (v === "ERROR" || v === "DISCONNECTED" || v === "FAILED") return <Badge variant="destructive">{s.charAt(0) + s.slice(1).toLowerCase()}</Badge>;
  return <Badge variant="outline">{s.charAt(0) + s.slice(1).toLowerCase()}</Badge>;
}

function CampaignTable({ rows }: { rows: Numbers["byCampaign"] }) {
  return (
    <Panel title="By campaign" className="min-w-0">
      {rows.length === 0 ? (
        <p className="px-3 py-4 text-sm text-fg-tertiary">No campaigns yet. Start one in Campaigns and its numbers show here.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="twenty-table">
            <thead>
              <tr>
                <th>Campaign</th>
                <th className="text-right">Enrolled</th>
                <th className="text-right">Emailed</th>
                <th className="text-right">Replied</th>
                <th className="text-right">Reply rate</th>
                <th className="text-right">Meetings</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="max-w-56">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate">{r.name}</span>
                      {statusBadge(r.status)}
                    </span>
                  </td>
                  <td className="text-right tabular-nums">{num(r.enrolled)}</td>
                  <td className="text-right tabular-nums">{num(r.emailed)}</td>
                  <td className="text-right tabular-nums">{num(r.replied)}</td>
                  <td className="text-right tabular-nums">{pct(r.replyRate)}</td>
                  <td className="text-right tabular-nums">{num(r.meetings)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function MailboxTable({ rows }: { rows: Numbers["byMailbox"] }) {
  return (
    <Panel title="By inbox" className="min-w-0">
      {rows.length === 0 ? (
        <p className="px-3 py-4 text-sm text-fg-tertiary">No inboxes connected. Connect one in Settings to send from your own address.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="twenty-table">
            <thead>
              <tr>
                <th>Inbox</th>
                <th className="text-right">Emailed</th>
                <th className="text-right">Replied</th>
                <th className="text-right">Reply rate</th>
                <th className="text-right">Bounced</th>
                <th className="text-right">Bounce rate</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="max-w-56">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate">{r.email}</span>
                      {statusBadge(r.status)}
                    </span>
                  </td>
                  <td className="text-right tabular-nums">{num(r.emailed)}</td>
                  <td className="text-right tabular-nums">{num(r.replied)}</td>
                  <td className="text-right tabular-nums">{pct(r.replyRate)}</td>
                  <td className="text-right tabular-nums">{num(r.bounced)}</td>
                  <td className={cn("text-right tabular-nums", (r.bounceRate ?? 0) > 0.05 && "font-medium text-tag-red")}>{pct(r.bounceRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function UsagePanel({ usage, series }: { usage: Numbers["usage"]; series: DayPoint[] }) {
  const byDay = new Map(usage.byDay.map((d) => [d.day, d]));
  const data = series.map((p) => ({ day: p.day, value: byDay.get(p.day)?.credits ?? 0 }));
  const actions = new Map<string, number>();
  for (const d of usage.byDay) for (const [a, c] of Object.entries(d.byAction)) actions.set(a, (actions.get(a) ?? 0) + c);
  const top = [...actions.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);

  return (
    <Panel title="Credits spent" meta={<span className="text-xs tabular-nums text-fg-tertiary">{num(usage.totalCredits)} in this range</span>}>
      {usage.totalCredits === 0 ? (
        <p className="px-3 py-4 text-sm text-fg-tertiary">No credits spent in this range.</p>
      ) : (
        <div className="grid gap-4 p-3 lg:grid-cols-[1fr_240px]">
          <ChartContainer config={LINE_CONFIG} className="aspect-auto h-40 w-full">
            <BarChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }} barCategoryGap={2}>
              <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.6} />
              <XAxis dataKey="day" tickLine={false} axisLine={false} tickFormatter={dayLabel} minTickGap={28} tickMargin={6} />
              <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={36} tickMargin={4} />
              <Tooltip
                cursor={{ fill: "var(--hover)" }}
                content={(p) => (
                  <ChartTip
                    {...(p as object)}
                    unit="credits"
                    extra={(day) => {
                      const d = byDay.get(day);
                      if (!d) return null;
                      return (
                        <ul className="mt-1 space-y-0.5 text-fg-tertiary">
                          {Object.entries(d.byAction)
                            .sort((a, b) => b[1] - a[1])
                            .slice(0, 5)
                            .map(([a, c]) => (
                              <li key={a}>
                                {actionLabel(a)}: <span className="tabular-nums">{num(c)}</span>
                              </li>
                            ))}
                        </ul>
                      );
                    }}
                  />
                )}
              />
              <Bar dataKey="value" fill="var(--color-value)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            </BarChart>
          </ChartContainer>
          <div>
            <p className="twenty-label mb-1">Where they went</p>
            <ul className="divide-y divide-border">
              {top.map(([a, c]) => (
                <li key={a} className="flex h-8 items-center justify-between gap-2 text-sm">
                  <span className="truncate text-fg-secondary">{actionLabel(a)}</span>
                  <span className="tabular-nums text-foreground">{num(c)}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Panel>
  );
}
