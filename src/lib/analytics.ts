import { z } from "zod";
import { OpError } from "./op-error";
import type { Caller } from "./sales/work";
import { workspaceEvidenceQuery, type Evidence } from "./sales/outcomes/evidence";
import { analyticsRange } from "./analytics-range";
import { reportSnapshot } from "./analytics/snapshot";
import {
  activityQuery,
  usageQuery,
  researchQuery,
  taskQuery,
  type CreditRow,
  type DailyCount,
  type ResearchRow,
  type TaskRow,
} from "./analytics/queries";
import { assembleAnalyticsReport, type AnalyticsReport } from "./analytics/assemble";

export const analyticsInput = z
  .object({
    from: z
      .string()
      .length(10)
      .optional()
      .describe("First UTC date, YYYY-MM-DD. Supply with to or omit both."),
    to: z
      .string()
      .length(10)
      .optional()
      .describe("Last UTC date, inclusive. At most 90 dates through today."),
    horizonDays: z.number().int().min(1).max(90).default(14),
    detail: z
      .boolean()
      .default(false)
      .describe("Include evidence, execution channels and spending breakdowns."),
  })
  .strict();
export const analyticsDescription =
  "Workspace activity and settled costs against equal elapsed time in the prior period. Exact direct replies per mature message, including follow-ups. Unknowns are unresolved. No recipient data or forecasts. Default 30 UTC dates.";

export function loadWorkspaceAnalytics(c: Caller, params: URLSearchParams) {
  const horizons = params.getAll("horizonDays");
  if (horizons.length > 1 || (horizons.length && !/^([1-9]|[1-8][0-9]|90)$/.test(horizons[0])))
    throw new OpError("Choose 1 to 90 days of observation.");
  const horizonDays = Number(horizons[0] ?? 14);
  return reportSnapshot(c, "sales_analytics", async (s) => {
    const range = analyticsRange(params, s.now);
    const counts = await s.query<DailyCount>(activityQuery(s, range));
    const credits = await s.query<CreditRow>(usageQuery(s, range));
    const research = await s.query<ResearchRow>(researchQuery(s, range));
    const tasks = await s.query<TaskRow>(taskQuery(s, range));
    const evidence = await s.query<Evidence>(
      workspaceEvidenceQuery(s.userId, range.start, range.stop, horizonDays, s.now),
    );
    return assembleAnalyticsReport(range, horizonDays, { counts, credits, research, tasks, evidence });
  });
}

export function compactReport(report: AnalyticsReport, detail: boolean) {
  const { range, metrics, cohort, asOf, spend, channels } = report;
  const receipt =
    cohort.state === "over_limit" || detail
      ? cohort
      : {
          unit: cohort.unit,
          state: cohort.state,
          horizonDays: cohort.horizonDays,
          accepted: cohort.accepted,
          eligible: cohort.eligible,
          mature: cohort.mature,
          pending: cohort.pending,
          replies: cohort.replies,
          interested: cohort.interested,
          optOut: cohort.optOut,
          unknown: cohort.unknown,
          possible: cohort.possible,
        };
  return {
    asOf,
    range,
    columns: ["current", "previous"] as const,
    metrics: Object.fromEntries(metrics.map((m) => [m.id, [m.value, m.previous]])),
    cohort: receipt,
    ...(detail ? { spend, channels } : {}),
  };
}

export async function workspaceAnalytics(c: Caller, raw: unknown) {
  const parsed = analyticsInput.safeParse(raw);
  if (!parsed.success) throw new OpError("Check analytics dates, observation days and detail.");
  const { from, to, horizonDays, detail } = parsed.data;
  const params = new URLSearchParams({
    horizonDays: String(horizonDays),
    ...(from && { from }),
    ...(to && { to }),
  });
  return compactReport(await loadWorkspaceAnalytics(c, params), detail);
}
