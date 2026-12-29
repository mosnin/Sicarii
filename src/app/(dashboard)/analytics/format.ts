import type { AnalyticsReport } from "@/lib/analytics/assemble";
import { amount } from "@/components/outreach/outcomes/format";
import { usd } from "@/lib/sales/amount";

export type Report = AnalyticsReport & { workspaceName: string };
type Metric = Report["metrics"][number]["id"];
export const labels: Record<Metric, string> = {
  people: "New people",
  companies: "New companies",
  opportunities: "New deals",
  sent: "Messages sent",
  initial: "First emails",
  booked: "Meetings logged",
  replies: "Replies received",
  positive: "Positive replies",
  optOut: "Opt-outs",
  completed: "Tasks completed",
  credits: "Credits used",
  researchMicros: "Research spend",
};
export const groups = [
  ["people", "companies", "opportunities"],
  ["sent", "initial", "replies", "positive", "optOut", "booked"],
  ["completed", "credits", "researchMicros"],
] as const;
export const dayKeys = [
  "people",
  "companies",
  "opportunities",
  "sent",
  "initial",
  "replies",
  "positive",
  "optOut",
  "booked",
  "credits",
] as const;
export function display(id: Metric, n: number) {
  return id === "researchMicros" ? usd(n) : amount(n);
}
export function duration(seconds: number | null) {
  if (seconds === null) return "No data";
  if (seconds < 60) return amount(seconds) + "s";
  if (seconds < 3600) return amount(seconds / 60) + " min";
  if (seconds < 86400) return amount(seconds / 3600) + " hr";
  return amount(seconds / 86400) + " days";
}

export function dailyFile(report: AnalyticsReport) {
  const date = /^\d{4}-\d{2}-\d{2}$/;
  const rows = report.days.map((v) => {
    if (!date.test(v.day)) throw new Error("Invalid day");
    const cells = dayKeys.map((k) => v[k]);
    if (cells.some((n) => !Number.isSafeInteger(n) || n < 0)) throw new Error("Invalid count");
    return [v.day, ...cells].join(",");
  });
  return [["date_utc", ...dayKeys].join(","), ...rows].join("\r\n") + "\r\n";
}
export function downloadDays(report: AnalyticsReport) {
  const url = URL.createObjectURL(new Blob([dailyFile(report)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "scalar-workspace-" + report.range.from + "-through-" + report.range.to + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
