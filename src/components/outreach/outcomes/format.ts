import type { Report } from "@/lib/sales/outcomes/report";

export const names = { reply: "Direct replies", interested: "Interested", optOut: "Opt-outs" };
export const amount = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
export function percent(p: number) {
  if (p > 0 && p < 0.001) return "<0.1%";
  if (p < 1 && p > 0.999) return ">99.9%";
  return amount(p * 100) + "%";
}
// Finite plans have nonzero probability in both tails. A numeric sum
// can still round to 0 or 1. Never display those as promises.
export function chance(p: number) {
  return p < 0.001 ? "<0.1%" : p > 0.999 ? ">99.9%" : percent(p);
}
export function bounds(low: number, high: number, format: (n: number) => string = percent) {
  const a = format(low);
  if (low === high) return a;
  const b = format(high);
  if (a !== b) return a + " to " + b;
  if (a.startsWith("<") || a.startsWith(">")) return a;
  for (const digits of [2, 3, 4]) {
    const rounded = (x: number) =>
      (format === amount ? x : x * 100).toLocaleString("en-US", { maximumFractionDigits: digits }) +
      (format === amount ? "" : "%");
    if (rounded(low) !== rounded(high)) return rounded(low) + " to " + rounded(high);
  }
  return "About " + a;
}
export function observed(r: Pick<Report, "wins" | "mature" | "unknown">) {
  return !r.mature || r.mature === r.unknown
    ? "Unknown"
    : bounds(r.wins / r.mature, (r.wins + r.unknown) / r.mature);
}
export const timeLabel = (s: string) => s.slice(0, 10) + " " + s.slice(11, 16) + " UTC";
export const minusDays = (iso: string, n: number) =>
  new Date(Date.parse(iso + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);

export function weeklyFile(r: Report) {
  const columns = [
    "week_start_utc",
    "outcome",
    "unit",
    "days",
    "initial_sends",
    "mature",
    "observed_outcomes",
    "unresolved",
    "pending",
    "as_of_utc",
  ];
  const rows = (r.weeks ?? []).map((w) => [
    w.week,
    r.endpoint,
    r.unit,
    r.horizonDays,
    w.observed,
    w.mature,
    w.wins,
    w.unknown,
    w.observed - w.mature,
    r.asOf,
  ]);
  return [columns, ...rows].map((c) => c.join(",")).join("\r\n") + "\r\n";
}
export function downloadWeeks(r: Report) {
  const url = URL.createObjectURL(new Blob([weeklyFile(r)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.download = `scalar-${r.endpoint}-${r.from}-${r.through}.csv`;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
