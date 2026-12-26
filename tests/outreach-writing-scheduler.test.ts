// Follow-up step gating (Card 0020, gap row 3): never write step N+1 while
// step N is not SENT, followUps=false means step 0 only, follow-ups wait
// their gap, the last SENT step completes the enrollment, and the per-tenant
// draft cap holds.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignEnrollment: { findMany: vi.fn(), update: vi.fn().mockResolvedValue({}) },
  },
}));
vi.mock("@/lib/outreach/settings", () => ({
  getOutreachSettings: vi.fn().mockResolvedValue({ followUps: true, followUpDays: [3, 5] }),
}));
vi.mock("@/lib/outreach/writer", () => ({
  writeStepForEnrollment: vi.fn().mockResolvedValue({ status: "written", outboundId: "o1", step: 0, kind: "COLD" }),
}));

import { prisma } from "@/lib/prisma";
import { writeStepForEnrollment } from "@/lib/outreach/writer";
import { DRAFTS_PER_TENANT, followUpGapDays, nextAction, runCampaignScheduler, type StepRow } from "@/lib/outreach/campaign-scheduler";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-09T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * DAY);
const base = {
  enrollmentStatus: "ACTIVE",
  campaignStatus: "ACTIVE",
  sequenceLength: 3,
  followUps: true,
  followUpDays: [3, 5],
  settingsFollowUpDays: [4, 4],
  nextDueAt: null as Date | null,
  rows: [] as StepRow[],
  now,
};

describe("nextAction", () => {
  it("writes step 0 for a new enrollment", () => {
    expect(nextAction(base)).toEqual({ action: "write", step: 0, notBefore: null });
  });

  it("does nothing for paused campaigns or stopped enrollments", () => {
    expect(nextAction({ ...base, campaignStatus: "PAUSED" })).toEqual({ action: "none" });
    expect(nextAction({ ...base, enrollmentStatus: "STOPPED" })).toEqual({ action: "none" });
  });

  it("waits while step 0 is drafted but not SENT, whatever its status", () => {
    for (const status of ["PENDING_APPROVAL", "APPROVED", "HELD", "SENDING", "MAYBE_SENT", "FAILED", "REJECTED", "CANCELLED"] as const) {
      const r = nextAction({ ...base, nextDueAt: ago(10), rows: [{ step: 0, status, sentAt: null }] });
      expect(r).toEqual({ action: "wait_draft", step: 0 });
    }
  });

  it("never writes step 2 while step 1 is not SENT", () => {
    const rows: StepRow[] = [
      { step: 0, status: "SENT", sentAt: ago(20) },
      { step: 1, status: "PENDING_APPROVAL", sentAt: null },
    ];
    expect(nextAction({ ...base, rows, nextDueAt: ago(1) })).toEqual({ action: "wait_draft", step: 1 });
  });

  it("waits the follow-up gap after the send, then writes with notBefore", () => {
    const rows: StepRow[] = [{ step: 0, status: "SENT", sentAt: ago(1) }];
    const wait = nextAction({ ...base, rows, nextDueAt: ago(1) });
    expect(wait).toEqual({ action: "wait_due", step: 1, dueAt: new Date(ago(1).getTime() + 3 * DAY) });
    const due = nextAction({ ...base, rows: [{ step: 0, status: "SENT", sentAt: ago(4) }], nextDueAt: ago(4) });
    expect(due).toEqual({ action: "write", step: 1, notBefore: new Date(ago(4).getTime() + 3 * DAY) });
  });

  it("uses the second gap for step 2 and honors a later nextDueAt from the send engine", () => {
    const rows: StepRow[] = [
      { step: 0, status: "SENT", sentAt: ago(30) },
      { step: 1, status: "SENT", sentAt: ago(6) },
    ];
    expect(nextAction({ ...base, rows }).action).toBe("write");
    const later = new Date(now.getTime() + DAY);
    expect(nextAction({ ...base, rows, nextDueAt: later })).toEqual({ action: "wait_due", step: 2, dueAt: later });
  });

  it("followUps=false: only step 0, then complete once it is sent", () => {
    expect(nextAction({ ...base, followUps: false })).toEqual({ action: "write", step: 0, notBefore: null });
    expect(nextAction({ ...base, followUps: false, rows: [{ step: 0, status: "SENT", sentAt: ago(10) }] })).toEqual({ action: "complete" });
  });

  it("completes when the last step is SENT", () => {
    const rows: StepRow[] = [0, 1, 2].map((step) => ({ step, status: "SENT" as const, sentAt: ago(10 - step) }));
    expect(nextAction({ ...base, rows })).toEqual({ action: "complete" });
  });

  it("falls back to settings gaps, then the last gap, then 3 days", () => {
    expect(followUpGapDays(1, [], [4, 6])).toBe(4);
    expect(followUpGapDays(3, [2, 5], [])).toBe(5);
    expect(followUpGapDays(1, [], [])).toBe(3);
  });
});

describe("runCampaignScheduler", () => {
  beforeEach(() => {
    vi.mocked(writeStepForEnrollment).mockClear();
    vi.mocked(prisma.campaignEnrollment.update).mockClear();
  });

  it("caps drafts per tenant per run and marks completed enrollments", async () => {
    const fresh = Array.from({ length: DRAFTS_PER_TENANT + 5 }, (_, i) => ({
      id: `e${i}`, userId: "u1", status: "ACTIVE", nextDueAt: null,
      campaign: { status: "ACTIVE", sequenceLength: 3, followUpDays: [3, 5] },
      outbound: [],
    }));
    const done = {
      id: "done", userId: "u2", status: "ACTIVE", nextDueAt: ago(1),
      campaign: { status: "ACTIVE", sequenceLength: 1, followUpDays: [] },
      outbound: [{ step: 0, status: "SENT", sentAt: ago(2) }],
    };
    vi.mocked(prisma.campaignEnrollment.findMany).mockResolvedValue([...fresh, done] as never);

    const report = await runCampaignScheduler(now);
    expect(writeStepForEnrollment).toHaveBeenCalledTimes(DRAFTS_PER_TENANT);
    expect(report.written).toBe(DRAFTS_PER_TENANT);
    expect(report.tenantsCapped).toEqual(["u1"]);
    expect(report.completed).toBe(1);
    expect(prisma.campaignEnrollment.update).toHaveBeenCalledWith({ where: { id: "done" }, data: { status: "COMPLETED", nextDueAt: null } });
  });

  it("only queries active enrollments of active campaigns that are due or new, scoped per row by userId", async () => {
    vi.mocked(prisma.campaignEnrollment.findMany).mockResolvedValue([] as never);
    await runCampaignScheduler(now);
    const arg = vi.mocked(prisma.campaignEnrollment.findMany).mock.calls.at(-1)![0] as { where: Record<string, unknown> };
    expect(arg.where).toMatchObject({
      status: "ACTIVE",
      campaign: { status: "ACTIVE" },
      OR: [{ nextDueAt: { lte: now } }, { nextStep: 0, outbound: { none: {} } }],
    });
  });

  it("parks a waiting follow-up until it is due instead of writing it", async () => {
    vi.mocked(prisma.campaignEnrollment.findMany).mockResolvedValue([
      {
        id: "w", userId: "u1", status: "ACTIVE", nextDueAt: ago(0.5),
        campaign: { status: "ACTIVE", sequenceLength: 3, followUpDays: [3, 5] },
        outbound: [{ step: 0, status: "SENT", sentAt: ago(1) }],
      },
    ] as never);
    const report = await runCampaignScheduler(now);
    expect(writeStepForEnrollment).not.toHaveBeenCalled();
    expect(report.waiting).toBe(1);
    expect(prisma.campaignEnrollment.update).toHaveBeenCalledWith({
      where: { id: "w" },
      data: { nextDueAt: new Date(ago(1).getTime() + 3 * DAY), nextStep: 1 },
    });
  });
});
