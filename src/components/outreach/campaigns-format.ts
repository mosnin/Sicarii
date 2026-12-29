// Shared, client-safe labels for the campaign screens.

import type { BadgeVariant } from "@/components/outreach/outbox-format";

export type CampaignStatus = "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED";

export interface CampaignStatsView {
  enrolled: number;
  active: number;
  completed: number;
  stopped: number;
  written: number;
  waitingApproval: number;
  sent: number;
  replied: number;
  meetings: number;
  optedOut: number;
  bounced: number;
  noTip: number;
  writeFailed: number;
}

export const CAMPAIGN_STATUS: Record<string, { label: string; variant: BadgeVariant }> = {
  DRAFT: { label: "Draft", variant: "secondary" },
  ACTIVE: { label: "Active", variant: "success" },
  PAUSED: { label: "Paused", variant: "warning" },
  ARCHIVED: { label: "Archived", variant: "outline" },
};

export const ENROLLMENT_STATUS: Record<string, { label: string; variant: BadgeVariant }> = {
  ACTIVE: { label: "In sequence", variant: "primary" },
  COMPLETED: { label: "Finished", variant: "secondary" },
  STOPPED: { label: "Stopped", variant: "outline" },
};

const STOP_REASONS: Record<string, string> = {
  reply: "Replied",
  reply_from_company: "Someone at their company replied",
  meeting_booked: "Meeting booked",
  opt_out: "Opted out",
  permission: "Contact permission requires review",
  bounce: "Bounced",
  no_tip: "Nothing worth writing about yet",
  write_failed: "Scalar couldn't write a good email",
  manual: "Removed by hand",
  suppressed: "On the never-email list",
};

export function stopReasonLabel(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return STOP_REASONS[reason] ?? reason.replace(/_/g, " ");
}

export const SKIP_REASONS: Record<string, string> = {
  not_found: "not found",
  no_email: "no email address",
  invalid_email: "invalid email",
  suppressed: "on the never-email list",
  already_enrolled: "already in this campaign",
  company_cap: "two people from that company are already in",
};

/** "Enrolled 12. Skipped 3: 2 no email address, 1 already in this campaign." */
export function enrollSummary(res: { enrolled: number; skipped: { reason: string }[] }): string {
  const counts = new Map<string, number>();
  for (const s of res.skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  const head = `Enrolled ${res.enrolled.toLocaleString("en-US")}.`;
  if (!res.skipped.length) return head;
  const parts = [...counts].map(([r, n]) => `${n} ${SKIP_REASONS[r] ?? r.replace(/_/g, " ")}`);
  return `${head} Skipped ${res.skipped.length.toLocaleString("en-US")}: ${parts.join(", ")}.`;
}

export const STAT_LABELS: { key: keyof CampaignStatsView; label: string }[] = [
  { key: "enrolled", label: "Enrolled" },
  { key: "waitingApproval", label: "Waiting approval" },
  { key: "sent", label: "Sent" },
  { key: "replied", label: "Replied" },
  { key: "meetings", label: "Meetings" },
  { key: "optedOut", label: "Opted out" },
  { key: "bounced", label: "Bounced" },
];
