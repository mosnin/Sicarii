// Sending caps: a per-inbox daily cap, a warmup ramp for a new inbox, and a
// global ceiling across every inbox. AgentMail only handles requested
// replies. Its own ramp and the workspace ceiling also apply to those replies.

import type { OutboundKind } from "@/generated/prisma/client";

const DAY = 86_400_000;

export const COUNTED_KINDS: readonly OutboundKind[] = ["COLD", "FOLLOW_UP", "BREAKUP", "MANUAL"];

export const capacityFilter = () => ({
  OR: [
    {kind:{in:[...COUNTED_KINDS]}},
    {kind:"REPLY" as const,mailbox:{is:{provider:"AGENTMAIL" as const}}},
  ],
});

export function countsTowardCap(kind: OutboundKind): boolean {
  return COUNTED_KINDS.includes(kind);
}

export interface WarmupInbox {
  dailyCap: number;
  warmupStartedAt: Date | null;
  warmupStartSends: number;
  warmupDailyIncrease: number;
}

/** Whole days since warmup began (day 0 = the start day), on UTC day lines. */
export function warmupDays(startedAt: Date, now: Date): number {
  const a = Math.floor(startedAt.getTime() / DAY);
  const b = Math.floor(now.getTime() / DAY);
  return Math.max(0, b - a);
}

/** Today's cap for one inbox: the ramp while warming up, never above dailyCap. */
export function effectiveDailyCap(inbox: WarmupInbox, now: Date): number {
  const cap = Math.max(0, inbox.dailyCap);
  if (!inbox.warmupStartedAt) return cap;
  const ramp = Math.max(0, inbox.warmupStartSends) + warmupDays(inbox.warmupStartedAt, now) * Math.max(0, inbox.warmupDailyIncrease);
  return Math.min(cap, ramp);
}

export function inboxRoomToday(inbox: WarmupInbox, sentToday: number, now: Date): number {
  return Math.max(0, effectiveDailyCap(inbox, now) - sentToday);
}

export function globalRoomToday(maxDailySends: number, totalSentToday: number): number {
  return Math.max(0, maxDailySends - totalSentToday);
}

export interface InboxCandidate extends WarmupInbox {
  id: string;
  campaignIds: string[];
  sentToday: number;
}

/** The inbox with the most room today that may serve this campaign, or null.
 *  Ties go to the inbox that has sent least today. */
export function pickInbox<T extends InboxCandidate>(inboxes: T[], campaignId: string | null, now: Date): T | null {
  let best: { inbox: T; room: number } | null = null;
  for (const inbox of inboxes) {
    if (inbox.campaignIds.length > 0 && (!campaignId || !inbox.campaignIds.includes(campaignId))) continue;
    const room = inboxRoomToday(inbox, inbox.sentToday, now);
    if (room <= 0) continue;
    if (!best || room > best.room || (room === best.room && inbox.sentToday < best.inbox.sentToday)) best = { inbox, room };
  }
  return best?.inbox ?? null;
}
