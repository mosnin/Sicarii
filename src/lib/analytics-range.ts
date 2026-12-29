import { OpError } from "./op-error";

const MS = 86_400_000;
export const MAX_REPORT_DAYS = 90;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
function midnight(v: string | null): Date {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new OpError("Choose two UTC dates in YYYY-MM-DD format.");
  const d = new Date(v + "T00:00:00.000Z");
  if (!Number.isFinite(+d) || d.getUTCFullYear() < 1970 || ymd(d) !== v)
    throw new OpError("Choose a valid UTC calendar date.");
  return d;
}

// Calendar selection and observed interval differ on the current day.
// Give the comparison the same elapsed duration, down to the millisecond.
export function analyticsRange(params: URLSearchParams, now = new Date()) {
  if (!Number.isFinite(+now)) throw new OpError("Report clock unavailable.", 503);
  const custom = params.has("from") || params.has("to");
  if (params.getAll("from").length > 1 || params.getAll("to").length > 1)
    throw new OpError("Provide each date once.");
  const last = midnight(custom ? params.get("to") : ymd(now));
  const start = custom ? midnight(params.get("from")) : new Date(+last - 29 * MS);
  const end = new Date(+last + MS);
  const count = (+end - +start) / MS;
  if (count < 1 || count > MAX_REPORT_DAYS || +last > +now)
    throw new OpError("Choose 1 to " + MAX_REPORT_DAYS + " UTC dates through today.");
  const stop = new Date(Math.min(+end, +now));
  const previousStart = new Date(+start - count * MS);
  const previousStop = new Date(+stop - count * MS);
  return {
    from: ymd(start),
    to: ymd(last),
    days: Array.from({ length: count }, (_, i) => ymd(new Date(+start + i * MS))),
    start,
    end,
    stop,
    previousStart,
    previousStop,
    now,
  };
}
export type AnalyticsRange = ReturnType<typeof analyticsRange>;
