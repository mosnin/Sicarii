// Server-only: the one read behind the sending bar (Outbox) and the Home
// outreach card. Wraps the ops layer's sendingStatus and adds when office
// hours open next, as plain serialisable data for client components.

import { sendingStatus } from "@/lib/outreach/mailbox-operations";
import { nextOpening } from "@/lib/outreach/send-window";

export interface SendingSnapshot {
  paused: boolean;
  pausedReason: string | null;
  autopilot: boolean;
  autopilotIncludeWaiting: boolean;
  sentToday: number;
  maxDailySends: number;
  roomToday: number;
  inboxes: number;
  activeInboxes: number;
  /** Inboxes that are not sending and why ("Token expired", ...). */
  inboxProblems: { email: string; reason: string }[];
  window: {
    open: boolean;
    startHour: number;
    endHour: number;
    days: number[];
    timezone: string;
    nextOpening: string | null;
  };
  waiting: number;
  held: number;
  approved: number;
  maybeSent: number;
}

export async function loadSendingSnapshot(userId: string, now = new Date()): Promise<SendingSnapshot> {
  const s = await sendingStatus(userId, now);
  const next = s.window.openNowInDefaultZone
    ? null
    : nextOpening(now, s.window.defaultTimezone, { sendWindowStart: s.window.startHour, sendWindowEnd: s.window.endHour, sendWindowDays: s.window.days });
  return {
    paused: s.paused,
    pausedReason: s.pausedReason,
    autopilot: s.autopilot,
    autopilotIncludeWaiting:s.autopilotIncludeWaiting,
    sentToday: s.sentToday,
    maxDailySends: s.maxDailySends,
    roomToday: s.roomToday,
    inboxes: s.inboxes.length,
    activeInboxes: s.inboxes.filter((b) => b.status === "ACTIVE").length,
    inboxProblems: s.inboxes
      .filter((b) => b.status !== "ACTIVE")
      .map((b) => ({ email: b.email, reason: b.statusReason || b.status.toLowerCase() })),
    window: {
      open: s.window.openNowInDefaultZone,
      startHour: s.window.startHour,
      endHour: s.window.endHour,
      days: s.window.days,
      timezone: s.window.defaultTimezone,
      nextOpening: next ? next.toISOString() : null,
    },
    waiting: s.outbox.PENDING_APPROVAL ?? 0,
    held: s.outbox.HELD ?? 0,
    approved: s.outbox.APPROVED ?? 0,
    maybeSent: s.outbox.MAYBE_SENT ?? 0,
  };
}
