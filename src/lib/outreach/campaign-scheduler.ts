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
import { rowTurns } from "./row-turns";
import { backgroundWork } from "@/lib/wallet/context";
import { getOutreachSettings } from "@/lib/outreach/settings";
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
  interrupted: boolean;
}

// A stop, reply, reschedule or campaign pause between discovery and
// execution invalidates this turn. Updating scheduling metadata alone
// does not invalidate a writer already working on this version.
export async function runCampaignScheduler(now = new Date()): Promise<SchedulerReport> {
  const report: SchedulerReport = {
    scanned: 0,
    written: 0,
    completed: 0,
    stopped: 0,
    unusable: 0,
    waiting: 0,
    errors: 0,
    tenantsCapped: [],
    interrupted: false,
  };
  const result = await rowTurns({
    queue: "writing",
    now,
    limit: ENROLLMENTS_PER_RUN,
    perTenant: DRAFTS_PER_TENANT,
    end: performance.now() + 40000,
    visit: (userId, id) =>
      backgroundWork(
        "campaigns",
        async (): Promise<"stop" | void> => {
          const e = await prisma.campaignEnrollment.findFirst({
            where: {
              id,
              userId,
              status: "ACTIVE",
              campaign: { userId, status: "ACTIVE" },
              contact: { userId },
              OR: [{ nextDueAt: { lte: now } }, { nextStep: 0, nextDueAt: null, outbound: { none: {} } }],
            },
            select: {
              id: true,
              status: true,
              updatedAt: true,
              lastOfferedAt: true,
              nextStep: true,
              nextDueAt: true,
              campaign: {
                select: { status: true, sequenceLength: true, followUpDays: true, updatedAt: true },
              },
              outbound: { where: { userId }, select: { step: true, status: true, sentAt: true } },
            },
          });
          if (!e) return;
          const settings = await getOutreachSettings(userId);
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
          if (next.action === "none") return;
          const lastOfferedAt = new Date(Math.max(+now, (e.lastOfferedAt?.getTime() ?? 0) + 1));
          const { count } = await prisma.campaignEnrollment.updateMany({
            where: {
              id,
              userId,
              status: "ACTIVE",
              updatedAt: e.updatedAt,
              lastOfferedAt: e.lastOfferedAt,
              campaign: { userId, status: "ACTIVE", updatedAt: e.campaign.updatedAt },
              nextDueAt: e.nextDueAt,
              nextStep: e.nextStep,
            },
            data: {
              lastOfferedAt,
              ...(next.action === "complete"
                ? { status: "COMPLETED" as const, nextDueAt: null }
                : next.action === "wait_due"
                  ? { nextDueAt: next.dueAt, nextStep: next.step }
                  : next.action === "wait_draft"
                    ? { nextDueAt: null }
                    : { updatedAt: e.updatedAt }),
            },
          });
          if (!count) {
            report.waiting++;
            return;
          }
          if (next.action === "complete") {
            report.completed++;
            return;
          }
          if (next.action !== "write") {
            report.waiting++;
            return;
          }
          try {
            const res = await writeStepForEnrollment(userId, id, {
              step: next.step,
              scheduled: true,
              notBefore: next.notBefore,
              settings,
              expected: { updatedAt: e.updatedAt, campaignAt: e.campaign.updatedAt, lastOfferedAt },
            });
            if (res.status === "written") report.written++;
            else if (res.status === "stopped") report.stopped++;
            else if (res.status === "unusable") report.unusable++;
            else report.waiting++;
          } catch (err) {
            if (err instanceof OpError && [402, 403, 501].includes(err.status)) {
              report.waiting++;
              return "stop";
            }
            if (err instanceof OpError && err.status === 409) {
              report.waiting++;
              return;
            }
            throw err;
          }
        },
        userId,
      ),
  });
  report.scanned = result.attempts;
  report.errors = result.errors;
  report.tenantsCapped = result.capped;
  report.interrupted = result.interrupted;
  if (report.errors)
    console.error(JSON.stringify({ event: "sales.drafting.deferred", errors: report.errors }));
  return report;
}
