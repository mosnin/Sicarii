// The campaign scheduler (Card 0020, gap row 3). Every 15 minutes (Inngest,
// src/inngest/outreach-campaigns.ts) it walks ACTIVE enrollments of ACTIVE
// campaigns that are due and writes the next step's draft into the Outbox.
//
// The contract with the send engine:
//   - the writer clears enrollment.nextDueAt when it writes a step's draft;
//   - after a successful send the send engine sets nextDueAt (any time at or
//     before the next step is due; the follow-up delay is enforced here too);
//   - so "due" = new enrollments (nextStep 0, no draft) + nextDueAt <= now.
// Rules held here, whatever the send engine does:
//   - step N+1 is never written while step N is not SENT;
//   - settings.followUps = false means only step 0 is ever written;
//   - the follow-up waits campaign.followUpDays[N] days after step N went out;
//   - when the last step is SENT the enrollment is COMPLETED;
//   - at most DRAFTS_PER_TENANT drafts per tenant per run.

import { prisma } from "@/lib/prisma";
import type { OutboundStatus } from "@/generated/prisma/client";
import { getOutreachSettings, type OutreachSettings } from "@/lib/outreach/settings";
import { writeStepForEnrollment } from "@/lib/outreach/writer";
import { OpError } from "@/lib/op-error";

export const DRAFTS_PER_TENANT = 25;
export const ENROLLMENTS_PER_RUN = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface StepRow {
  step: number;
  status: OutboundStatus;
  sentAt: Date | null;
}

export type NextAction =
  | { action: "write"; step: number; notBefore: Date | null }
  | { action: "wait_due"; step: number; dueAt: Date }
  | { action: "wait_draft"; step: number }
  | { action: "complete" }
  | { action: "none" };

/** Days to wait before follow-up `step` (1-based follow-up index into the gaps). */
export function followUpGapDays(step: number, campaignDays: number[], settingsDays: number[]): number {
  const i = step - 1;
  const pick = (arr: number[]) => (arr.length ? arr[Math.min(i, arr.length - 1)] : undefined);
  return pick(campaignDays) ?? pick(settingsDays) ?? 3;
}

/**
 * Pure: what to do next for one enrollment, from its outbound rows.
 * A row for a step that is not SENT (pending, held, sending, maybe sent,
 * failed, rejected, cancelled) blocks everything after it.
 */
export function nextAction(input: {
  enrollmentStatus: string;
  campaignStatus: string;
  sequenceLength: number;
  followUps: boolean;
  followUpDays: number[];
  settingsFollowUpDays: number[];
  nextDueAt: Date | null;
  rows: StepRow[];
  now: Date;
}): NextAction {
  if (input.enrollmentStatus !== "ACTIVE" || input.campaignStatus !== "ACTIVE") return { action: "none" };
  const length = input.followUps ? Math.max(1, input.sequenceLength) : 1;
  const sent = input.rows.filter((r) => r.status === "SENT");
  const lastSent = sent.length ? Math.max(...sent.map((r) => r.step)) : -1;
  if (lastSent >= length - 1) return { action: "complete" };
  const step = lastSent + 1;
  if (input.rows.some((r) => r.step >= step)) return { action: "wait_draft", step };
  if (step === 0) return { action: "write", step: 0, notBefore: null };

  const lastRow = sent.find((r) => r.step === lastSent);
  const gap = followUpGapDays(step, input.followUpDays, input.settingsFollowUpDays) * DAY_MS;
  const fromSend = lastRow?.sentAt ? lastRow.sentAt.getTime() + gap : input.now.getTime();
  const due = new Date(Math.max(fromSend, input.nextDueAt?.getTime() ?? 0));
  if (due.getTime() > input.now.getTime()) return { action: "wait_due", step, dueAt: due };
  return { action: "write", step, notBefore: due };
}

export interface SchedulerReport {
  scanned: number;
  written: number;
  completed: number;
  stopped: number;
  unusable: number;
  waiting: number;
  errors: number;
  tenantsCapped: string[];
}

/** The per-tenant cap applies to this pass. Reservations also fence each enrollment step. */
export async function runCampaignScheduler(now = new Date()): Promise<SchedulerReport> {
  const report: SchedulerReport = { scanned: 0, written: 0, completed: 0, stopped: 0, unusable: 0, waiting: 0, errors: 0, tenantsCapped: [] };

  const due = await prisma.campaignEnrollment.findMany({
    where: {
      status: "ACTIVE",
      campaign: { status: "ACTIVE" },
      OR: [{ nextDueAt: { lte: now } }, { nextStep: 0, outbound: { none: {} } }],
    },
    orderBy: [{ nextDueAt: "asc" }, { createdAt: "asc" }],
    take: ENROLLMENTS_PER_RUN,
    select: {
      id: true, userId: true, status: true, nextDueAt: true,
      campaign: { select: { status: true, sequenceLength: true, followUpDays: true } },
      outbound: { select: { step: true, status: true, sentAt: true } },
    },
  });
  report.scanned = due.length;

  const settingsCache = new Map<string, OutreachSettings>();
  const draftsByTenant = new Map<string, number>();
  const outOfCredits = new Set<string>();

  for (const e of due) {
    try {
      let settings = settingsCache.get(e.userId);
      if (!settings) {
        settings = await getOutreachSettings(e.userId);
        settingsCache.set(e.userId, settings);
      }
      const next = nextAction({
        enrollmentStatus: e.status,
        campaignStatus: e.campaign.status,
        sequenceLength: e.campaign.sequenceLength,
        followUps: settings.followUps,
        followUpDays: e.campaign.followUpDays,
        settingsFollowUpDays: settings.followUpDays,
        nextDueAt: e.nextDueAt,
        rows: e.outbound,
        now,
      });

      if (next.action === "complete") {
        await prisma.campaignEnrollment.update({ where: { id: e.id }, data: { status: "COMPLETED", nextDueAt: null } });
        report.completed++;
        continue;
      }
      if (next.action === "wait_due") {
        // Park it until the follow-up is due so it is not rescanned every run.
        await prisma.campaignEnrollment.update({ where: { id: e.id }, data: { nextDueAt: next.dueAt, nextStep: next.step } });
        report.waiting++;
        continue;
      }
      if (next.action === "wait_draft") {
        // A draft is waiting for approval or delivery; the send engine sets nextDueAt again after it sends.
        if (e.nextDueAt) await prisma.campaignEnrollment.update({ where: { id: e.id }, data: { nextDueAt: null } });
        report.waiting++;
        continue;
      }
      if (next.action !== "write") continue;

      if (outOfCredits.has(e.userId)) continue;
      const count = draftsByTenant.get(e.userId) ?? 0;
      if (count >= DRAFTS_PER_TENANT) {
        if (!report.tenantsCapped.includes(e.userId)) report.tenantsCapped.push(e.userId);
        continue;
      }
      draftsByTenant.set(e.userId, count + 1);

      const res = await writeStepForEnrollment(e.userId, e.id, { step: next.step, scheduled:true, notBefore: next.notBefore, settings });
      if (res.status === "written") report.written++;
      else if (res.status === "stopped") report.stopped++;
      else if (res.status === "unusable") report.unusable++;
      else report.waiting++;
    } catch (err) {
      if (err instanceof OpError && (err.status === 402 || err.status === 501)) {
        // Out of credits or no model key: skip this tenant for the rest of the run.
        outOfCredits.add(e.userId);
        continue;
      }
      if(err instanceof OpError && err.status===409) { report.waiting++; continue; }
      report.errors++;
      console.error("campaign scheduler: enrollment failed", e.id, err instanceof OpError?err.status:500);
    }
  }
  return report;
}
