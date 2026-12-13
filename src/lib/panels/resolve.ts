/**
 * The one resolver for BI panels: a normalized definition and the tenant's
 * rows in, one answer out. Pure, so every branch is tested offline
 * (tests/panels.test.ts). One branch per vocabulary value, nothing else.
 */

import { SIGNAL_KIND_LABELS, type SignalKind } from "@/lib/signals/core";

import { CLOSED_ONLY, DATE_DIMENSIONS, type Dimension, type Measure, type PanelDefinition, type Window } from "./vocabulary";

export interface DealRow {
  id: string;
  stage: string;
  amount: number | null;
  currency: string | null;
  pipelineId: string;
  pipelineName: string;
  createdAt: Date;
  closedAt: Date | null;
  updatedAt: Date;
}

export interface SignalRow {
  kind: SignalKind;
  detector: string;
  score: number;
  observedAt: Date;
}

export interface PanelPoint {
  key: string;
  label: string;
  value: number;
}

export interface PanelAnswer {
  points: PanelPoint[];
  /** The measure over everything that matched, ungrouped. */
  scalar: number;
  /** Records that matched. */
  total: number;
  unit: "count" | "currency" | "days" | "score";
  /** The ISO 4217 code a `value` is in (minor units). */
  currency?: string;
  /** True when more buckets matched than `limit` shows. The totals still cover every record read. */
  truncated: boolean;
  /** True when there were more records than the resolver reads, so the totals are partial too. */
  partial: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const STAGE_ORDER = ["NEW", "ENRICHED", "PROSPECTING", "ENGAGING", "REPLYING", "WON", "LOST"] as const;
const STAGE_LABELS: Record<string, string> = {
  NEW: "New",
  ENRICHED: "Enriched",
  PROSPECTING: "Prospecting",
  ENGAGING: "Engaging",
  REPLYING: "Replying",
  WON: "Won",
  LOST: "Lost",
};
const DETECTOR_LABELS: Record<string, string> = { scalar: "Scalar", graph: "Admetos Graph", enrichment: "Enrichment" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const closed = (stage: string) => stage === "WON" || stage === "LOST";

/** When a deal closed: its recorded close, else its last update for a deal that closed before closedAt existed. */
export function closeDate(d: DealRow): Date | null {
  if (!closed(d.stage)) return null;
  return d.closedAt ?? d.updatedAt;
}

/** The first moment the window covers, or null for all time. Quarters are calendar quarters in UTC. */
export function windowStart(w: Window, now: Date): Date | null {
  switch (w) {
    case "all":
      return null;
    case "30d":
      return new Date(now.getTime() - 30 * DAY_MS);
    case "90d":
      return new Date(now.getTime() - 90 * DAY_MS);
    case "quarter":
      return new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3, 1));
    case "year":
      return new Date(now.getTime() - 365 * DAY_MS);
  }
}

/** Monday of the date's ISO week, UTC. */
function weekStart(d: Date): Date {
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
}

function dateBucket(dim: Dimension, d: Date): { key: string; label: string } {
  if (dim === "closed_week" || dim === "observed_week") {
    const w = weekStart(d);
    return { key: w.toISOString().slice(0, 10), label: `Week of ${w.getUTCDate()} ${MONTHS[w.getUTCMonth()]}` };
  }
  if (dim === "closed_quarter") {
    const q = Math.floor(d.getUTCMonth() / 3) + 1;
    return { key: `${d.getUTCFullYear()}-Q${q}`, label: `Q${q} ${d.getUTCFullYear()}` };
  }
  const m = d.getUTCMonth();
  return { key: `${d.getUTCFullYear()}-${String(m + 1).padStart(2, "0")}`, label: `${MONTHS[m]} ${d.getUTCFullYear()}` };
}

/** The most common currency among valued deals; ties go to the code that sorts first. */
function commonCurrency(deals: readonly DealRow[]): string | undefined {
  const n = new Map<string, number>();
  for (const d of deals) if (d.amount != null && d.currency) n.set(d.currency, (n.get(d.currency) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
}

const round1 = (x: number) => Math.round(x * 10) / 10;

function reduce<T>(rows: readonly T[], measure: Measure, read: { amount?: (r: T) => number; days?: (r: T) => number; score?: (r: T) => number }): number {
  if (measure === "count") return rows.length;
  if (rows.length === 0) return 0;
  if (measure === "value") return rows.reduce((s, r) => s + read.amount!(r), 0);
  if (measure === "avg_days_to_close") return round1(rows.reduce((s, r) => s + read.days!(r), 0) / rows.length);
  return Math.round(rows.reduce((s, r) => s + read.score!(r), 0) / rows.length);
}

function group<T>(
  def: PanelDefinition,
  rows: readonly T[],
  bucketOf: (r: T) => { key: string; label: string } | null,
  value: (rs: readonly T[]) => number,
  order?: readonly string[],
): { points: PanelPoint[]; truncated: boolean } {
  if (def.dimension === "none") return { points: [], truncated: false };
  const buckets = new Map<string, { label: string; rows: T[] }>();
  for (const r of rows) {
    const b = bucketOf(r);
    if (!b) continue;
    const hit = buckets.get(b.key) ?? { label: b.label, rows: [] };
    hit.rows.push(r);
    buckets.set(b.key, hit);
  }
  let points = [...buckets.entries()].map(([key, b]) => ({ key, label: b.label, value: value(b.rows) }));
  if (order) points.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  else if (DATE_DIMENSIONS.has(def.dimension)) points.sort((a, b) => (a.key < b.key ? -1 : 1));
  else points.sort((a, b) => b.value - a.value || (a.label < b.label ? -1 : 1));
  const truncated = points.length > def.limit;
  // Dates keep the most recent buckets; everything else keeps the largest (or the first stages).
  if (truncated) points = DATE_DIMENSIONS.has(def.dimension) ? points.slice(-def.limit) : points.slice(0, def.limit);
  return { points, truncated };
}

export function resolveDeals(def: PanelDefinition, all: readonly DealRow[], now: Date): PanelAnswer {
  const closedQuestion = CLOSED_ONLY.has(def.dimension) || CLOSED_ONLY.has(def.measure);
  const start = windowStart(def.filter.window, now);
  let rows = all.filter((d) => {
    if (def.filter.stage === "open" && closed(d.stage)) return false;
    if (def.filter.stage === "won" && d.stage !== "WON") return false;
    if (def.filter.stage === "lost" && d.stage !== "LOST") return false;
    const at = closedQuestion ? closeDate(d) : d.createdAt;
    if (!at) return false;
    return !start || at >= start;
  });
  let currency: string | undefined;
  if (def.measure === "value") {
    currency = def.filter.currency || commonCurrency(rows);
    rows = rows.filter((d) => d.amount != null && d.currency === currency);
  }
  const read = {
    amount: (d: DealRow) => d.amount ?? 0,
    days: (d: DealRow) => Math.max(0, (closeDate(d)!.getTime() - d.createdAt.getTime()) / DAY_MS),
  };
  const bucketOf = (d: DealRow) => {
    switch (def.dimension) {
      case "stage":
        return { key: d.stage, label: STAGE_LABELS[d.stage] ?? d.stage };
      case "pipeline":
        return { key: d.pipelineId, label: d.pipelineName.trim() || "Pipeline" };
      case "created_month":
        return dateBucket("created_month", d.createdAt);
      case "closed_week":
      case "closed_month":
      case "closed_quarter": {
        const at = closeDate(d);
        return at ? dateBucket(def.dimension, at) : null;
      }
      default:
        return null;
    }
  };
  const { points, truncated } = group(def, rows, bucketOf, (rs) => reduce(rs, def.measure, read), def.dimension === "stage" ? STAGE_ORDER : undefined);
  return {
    points,
    scalar: reduce(rows, def.measure, read),
    total: rows.length,
    unit: def.measure === "value" ? "currency" : def.measure === "avg_days_to_close" ? "days" : "count",
    ...(currency ? { currency } : {}),
    truncated,
    partial: false,
  };
}

export function resolveSignals(def: PanelDefinition, all: readonly SignalRow[], now: Date): PanelAnswer {
  const start = windowStart(def.filter.window, now);
  const rows = all.filter((s) => !start || s.observedAt >= start);
  const read = { score: (s: SignalRow) => s.score };
  const bucketOf = (s: SignalRow) => {
    switch (def.dimension) {
      case "signal_kind":
        return { key: s.kind, label: SIGNAL_KIND_LABELS[s.kind] };
      case "detector":
        return { key: s.detector, label: DETECTOR_LABELS[s.detector] ?? s.detector };
      case "observed_week":
        return dateBucket("observed_week", s.observedAt);
      default:
        return null;
    }
  };
  const { points, truncated } = group(def, rows, bucketOf, (rs) => reduce(rs, def.measure, read));
  return { points, scalar: reduce(rows, def.measure, read), total: rows.length, unit: def.measure === "avg_score" ? "score" : "count", truncated, partial: false };
}
