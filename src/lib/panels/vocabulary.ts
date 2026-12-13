/**
 * BI panels: a question about Scalar's own data in a closed vocabulary, and
 * one shape of answer. The idea is Operate's panels-as-data
 * (mosnin/Clickup src/lib/panel.ts and data-stream.ts): a panel is a
 * definition, not code, so an agent can author one safely.
 *
 *     source -> filter -> dimension -> measure  =>  { points, scalar }
 *
 * The vocabulary is closed, and that is a security boundary rather than a
 * style rule. Every value below is enumerated, `normalizePanel` drops anything
 * else, and the resolver (resolve.ts) has one branch per value. Nothing is a
 * script, an expression or a column name, and every read is scoped to the
 * tenant, so the worst a hostile definition can draw is a differently grouped
 * view of records its author could already read.
 *
 * Pure: no Prisma, no network (tests/panels.test.ts).
 */

export const SOURCES = ["deals", "signals"] as const;
export type Source = (typeof SOURCES)[number];

export const DIMENSIONS = [
  "none",
  "stage",
  "pipeline",
  "closed_week",
  "closed_month",
  "closed_quarter",
  "created_month",
  "signal_kind",
  "detector",
  "observed_week",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const MEASURES = ["count", "value", "avg_days_to_close", "avg_score"] as const;
export type Measure = (typeof MEASURES)[number];

export const WINDOWS = ["all", "30d", "90d", "quarter", "year"] as const;
export type Window = (typeof WINDOWS)[number];

export const STAGE_FILTERS = ["any", "open", "won", "lost"] as const;
export type StageFilter = (typeof STAGE_FILTERS)[number];

export const SHAPES = ["metric", "bars", "table"] as const;
export type Shape = (typeof SHAPES)[number];

export interface PanelDefinition {
  source: Source;
  dimension: Dimension;
  measure: Measure;
  filter: {
    window: Window;
    /** Deals only. */
    stage: StageFilter;
    /** Deals only: the ISO 4217 code `value` sums in. Empty means the most common one among the matching deals. */
    currency: string;
  };
  shape: Shape;
  /** Buckets to return. A panel is a glance, not a report. */
  limit: number;
}

/** What each source can be grouped by and measured with. Anything else is not a question about it. */
export const LEGAL: Record<Source, { dimensions: readonly Dimension[]; measures: readonly Measure[] }> = {
  deals: {
    dimensions: ["none", "stage", "pipeline", "closed_week", "closed_month", "closed_quarter", "created_month"],
    measures: ["count", "value", "avg_days_to_close"],
  },
  signals: {
    dimensions: ["none", "signal_kind", "detector", "observed_week"],
    measures: ["count", "avg_score"],
  },
};

export const DATE_DIMENSIONS: ReadonlySet<Dimension> = new Set(["closed_week", "closed_month", "closed_quarter", "created_month", "observed_week"]);
/** Dimensions and measures that only mean something for a closed deal. */
export const CLOSED_ONLY: ReadonlySet<string> = new Set(["closed_week", "closed_month", "closed_quarter", "avg_days_to_close"]);

export const MAX_LIMIT = 24;
/** Records a panel reads at most; past it the answer says its totals are partial. */
export const MAX_ROWS = 5000;

export const DEFAULT_PANEL: PanelDefinition = {
  source: "deals",
  dimension: "stage",
  measure: "count",
  filter: { window: "all", stage: "any", currency: "" },
  shape: "bars",
  limit: 12,
};

const pick = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T =>
  typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;

/**
 * Any input, as a definition the resolver can answer. Total: unknown keys are
 * dropped, unknown values fall back to the source's default, and a dimension
 * or measure the source cannot answer is replaced, never passed through.
 */
export function normalizePanel(input: unknown): PanelDefinition {
  const o = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const f = o.filter && typeof o.filter === "object" && !Array.isArray(o.filter) ? (o.filter as Record<string, unknown>) : {};
  const source = pick(SOURCES, o.source, DEFAULT_PANEL.source);
  const legal = LEGAL[source];
  const dimension = pick(legal.dimensions, o.dimension, legal.dimensions[0]!);
  const measure = pick(legal.measures, o.measure, "count");
  const shape = pick(SHAPES, o.shape, dimension === "none" ? "metric" : "bars");
  const limitRaw = typeof o.limit === "number" && Number.isFinite(o.limit) ? Math.round(o.limit) : DEFAULT_PANEL.limit;
  const currency = typeof f.currency === "string" && /^[A-Z]{3}$/.test(f.currency) ? f.currency : "";
  return {
    source,
    dimension,
    measure,
    filter: {
      window: pick(WINDOWS, f.window, "all"),
      stage: source === "deals" ? pick(STAGE_FILTERS, f.stage, "any") : "any",
      currency: source === "deals" ? currency : "",
    },
    shape,
    limit: Math.min(MAX_LIMIT, Math.max(1, limitRaw)),
  };
}

/** The four questions Scalar answers out of the box, by name. */
export const PRESETS = {
  pipeline_by_stage: {
    title: "Pipeline by stage",
    definition: { source: "deals", dimension: "stage", measure: "count", filter: { window: "all", stage: "any", currency: "" }, shape: "bars", limit: 12 },
  },
  revenue_won_by_month: {
    title: "Revenue won by month",
    definition: { source: "deals", dimension: "closed_month", measure: "value", filter: { window: "year", stage: "won", currency: "" }, shape: "bars", limit: 12 },
  },
  signals_by_kind: {
    title: "Signals by kind, last 30 days",
    definition: { source: "signals", dimension: "signal_kind", measure: "count", filter: { window: "30d", stage: "any", currency: "" }, shape: "bars", limit: 12 },
  },
  deal_velocity: {
    title: "Days to close a won deal",
    definition: { source: "deals", dimension: "none", measure: "avg_days_to_close", filter: { window: "year", stage: "won", currency: "" }, shape: "metric", limit: 1 },
  },
} as const satisfies Record<string, { title: string; definition: PanelDefinition }>;
export type PresetName = keyof typeof PRESETS;
export const PRESET_NAMES = Object.keys(PRESETS) as PresetName[];

const DIMENSION_WORDS: Record<Dimension, string> = {
  none: "",
  stage: "by stage",
  pipeline: "by pipeline",
  closed_week: "by week closed",
  closed_month: "by month closed",
  closed_quarter: "by quarter closed",
  created_month: "by month created",
  signal_kind: "by kind",
  detector: "by where it was found",
  observed_week: "by week seen",
};
const MEASURE_WORDS: Record<Measure, string> = {
  count: "Count",
  value: "Value",
  avg_days_to_close: "Average days to close",
  avg_score: "Average score",
};
const WINDOW_WORDS: Record<Window, string> = { all: "", "30d": "last 30 days", "90d": "last 90 days", quarter: "this quarter", year: "last 12 months" };

/** What a dimension groups by, as a column heading: "Stage", "Month closed". */
export function dimensionName(d: Dimension): string {
  const w = DIMENSION_WORDS[d].replace(/^by /, "");
  return w ? w[0]!.toUpperCase() + w.slice(1) : "";
}

/** What a measure is called, as a column heading: "Count", "Average score". */
export const measureName = (m: Measure): string => MEASURE_WORDS[m];

/** One line saying what a definition asks, computed from it, never stored. */
export function describePanel(d: PanelDefinition): string {
  const what = d.source === "deals" ? (d.filter.stage === "any" ? "deals" : `${d.filter.stage} deals`) : "signals";
  return [`${MEASURE_WORDS[d.measure]} of ${what}`, DIMENSION_WORDS[d.dimension], WINDOW_WORDS[d.filter.window]].filter(Boolean).join(", ");
}

/** The vocabulary, as an agent reads it in a tool description. Generated, so it can never offer a value the resolver lacks. */
export function vocabularyText(): string {
  return [
    `source: ${SOURCES.join(" | ")}`,
    `dimension: deals ${LEGAL.deals.dimensions.join(" | ")}; signals ${LEGAL.signals.dimensions.join(" | ")}`,
    `measure: deals ${LEGAL.deals.measures.join(" | ")}; signals ${LEGAL.signals.measures.join(" | ")}`,
    `filter.window: ${WINDOWS.join(" | ")}; filter.stage (deals): ${STAGE_FILTERS.join(" | ")}; filter.currency (deals): an ISO 4217 code or empty`,
    `shape: ${SHAPES.join(" | ")}; limit: 1-${MAX_LIMIT}`,
  ].join(". ");
}
