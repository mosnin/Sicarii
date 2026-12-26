import type { readPlans } from "@/lib/sales/plans/read";
type Wire<T> = T extends Date
  ? string
  : T extends (infer V)[]
    ? Wire<V>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;
export type Page = Wire<Awaited<ReturnType<typeof readPlans>>>;
export type Entry = Page["items"][number];
export type Action = "propose" | "approve" | "pause" | "close";
export type Mutate = (action: Action, data: unknown) => Promise<{ id: string }>;
export const states: Record<string, string> = {
  draft: "Proposed",
  active: "Active",
  paused: "Paused",
  complete: "Complete",
  closed: "Closed",
};
export const state = (p: Entry) => (p.run?.executing ? "Running" : (states[p.status] ?? "Check status"));

export function explanation(p: Entry) {
  const reasons: Record<string, string> = {
    requested: "Paused on request. Existing reservations can still settle.",
    authorization: "Access changed. Check the approving admin and workspace permissions.",
    expired: "The approval window ended. Close this plan and propose new terms.",
    access: "Review agent access and purchases in Settings.",
    evidence: "Research evidence is missing or expired. Check the receipts and close this plan.",
    project: "Check that the original review project exists and is active.",
    setup: "Connect Admetos Research and its review store.",
    review: "Review the wallet, research limits and receipts before resuming.",
    budget:
      p.status === "paused"
        ? "A current quote exceeds the per-call limit. Check prices before resuming."
        : "The remaining budget could not cover another lookup.",
    empty: "This run found no matching accounts for review.",
    failed: "A lookup failed. Check the receipts before resuming.",
    closed: "This plan is closed. Its spending history remains available.",
  };
  return p.reason ? reasons[p.reason] : undefined;
}

export function when(date?: string | null) {
  if (!date) return "None";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(date));
}
export function next(p: Entry) {
  if (p.run?.executing) return "Running now";
  if (p.nextRunAt) return when(p.nextRunAt);
  if (p.status === "draft") return "Needs approval";
  return p.status === "paused" ? "On hold" : "No more runs";
}
