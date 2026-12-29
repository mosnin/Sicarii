// Enrollment filters (Card 0020): skip suppressed addresses and domains,
// invalid or missing emails, people already enrolled, and anyone beyond two
// active people per company; tenant scoping; agents can only pause.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn().mockResolvedValue([{ key: "e:ent1", n: 1 }]),
    salesCampaignChange: { create: vi.fn() },
    campaign: { findFirst: vi.fn(), update: vi.fn() },
    contact: { findMany: vi.fn() },
    contactSegment: { findMany: vi.fn().mockResolvedValue([]) },
    suppression: { findMany: vi.fn() },
    campaignEnrollment: { findMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    outboundEmail: { updateMany: vi.fn() },
  },
}));
vi.mock("@/lib/outreach/settings", () => ({
  OUTREACH_DEFAULTS: { sequenceLength: 3, followUpDays: [3, 5] },
}));
vi.mock("@/lib/outreach/campaign-access", () => ({
  campaignWrite: (_who: unknown, _id: unknown, apply: (tx: typeof prisma) => unknown) => apply(prisma),
}));
const reviewer = { userId: "u1", actor: "human:reviewer" };
const delegate = { userId: "u1", actor: "mcp:delegate" };

import { prisma } from "@/lib/prisma";
import {
  companyKey,
  enrollContacts,
  filterEnrollment,
  foldStats,
  normalizeFollowUpDays,
  retryWrites,
  setCampaignStatus,
} from "@/lib/outreach/campaign-operations";

const ctx = () => ({
  suppressedEmails: new Set<string>(),
  suppressedDomains: new Set<string>(),
  alreadyEnrolled: new Set<string>(),
  activeByCompany: new Map<string, number>(),
});
const c = (
  id: string,
  email: string | null,
  entityId: string | null = null,
  emailStatus: string | null = "verified",
) => ({ id, email, emailStatus, entityId });

describe("filterEnrollment", () => {
  it("skips missing and invalid emails", () => {
    const r = filterEnrollment(
      [c("a", null), c("b", "nope"), c("x", "x@acme.com", null, "invalid"), c("ok", "ok@acme.com")],
      ctx(),
    );
    expect(r.enroll.map((e) => e.id)).toEqual(["ok"]);
    expect(r.skipped).toEqual([
      { contactId: "a", reason: "no_email" },
      { contactId: "b", reason: "no_email" },
      { contactId: "x", reason: "invalid_email" },
    ]);
  });

  it("skips suppressed addresses and suppressed domains, case-insensitively", () => {
    const k = ctx();
    k.suppressedEmails.add("stop@acme.com");
    k.suppressedDomains.add("blocked.io");
    const r = filterEnrollment(
      [c("a", "Stop@Acme.com"), c("b", "anyone@blocked.io"), c("ok", "go@acme.com")],
      k,
    );
    expect(r.enroll.map((e) => e.id)).toEqual(["ok"]);
    expect(r.skipped.map((s) => s.reason)).toEqual(["suppressed", "suppressed"]);
  });

  it("skips people already enrolled and duplicates in the batch", () => {
    const k = ctx();
    k.alreadyEnrolled.add("a");
    const r = filterEnrollment([c("a", "a@x.com"), c("b", "b@y.com"), c("b", "b@y.com")], k);
    expect(r.enroll.map((e) => e.id)).toEqual(["b"]);
    expect(r.skipped).toEqual([{ contactId: "a", reason: "already_enrolled" }]);
  });

  it("allows at most two active people per company, counting existing enrollments", () => {
    const k = ctx();
    k.activeByCompany.set("e:ent1", 1);
    const r = filterEnrollment(
      [
        c("a", "a@acme.com", "ent1"),
        c("b", "b@acme.com", "ent1"),
        c("d1", "x@solo.io"),
        c("d2", "y@solo.io"),
        c("d3", "z@solo.io"),
      ],
      k,
    );
    expect(r.enroll.map((e) => e.id)).toEqual(["a", "d1", "d2"]);
    expect(r.skipped).toEqual([
      { contactId: "b", reason: "company_cap" },
      { contactId: "d3", reason: "company_cap" },
    ]);
  });

  it("keys a company by entity, else by email domain", () => {
    expect(companyKey({ entityId: "e1", email: "a@x.com" })).toBe("e:e1");
    expect(companyKey({ entityId: null, email: "A@X.com" })).toBe("d:x.com");
    expect(companyKey({ entityId: null, email: null })).toBeNull();
  });
});

describe("enrollContacts (mocked prisma)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loads only the tenant's contacts, batches the suppression check, and enrolls the survivors", async () => {
    vi.mocked(prisma.campaign.findFirst).mockResolvedValue({
      id: "camp",
      userId: "u1",
      status: "DRAFT",
      segmentId: null,
    } as never);
    vi.mocked(prisma.contact.findMany).mockResolvedValue([
      c("a", "a@acme.com", "ent1"),
      c("b", "b@acme.com", "ent1"),
      c("s", "s@stop.io"),
      c("i", "i@x.com", null, "invalid"),
    ] as never);
    vi.mocked(prisma.suppression.findMany).mockResolvedValue([{ kind: "DOMAIN", value: "stop.io" }] as never);
    vi.mocked(prisma.campaignEnrollment.findMany).mockResolvedValueOnce([] as never);
    vi.mocked(prisma.campaignEnrollment.createMany).mockResolvedValue({ count: 1 } as never);

    const r = await enrollContacts(reviewer, "camp", { contactIds: ["a", "b", "s", "i", "ghost"] });

    expect(vi.mocked(prisma.campaign.findFirst).mock.calls[0][0]).toEqual({
      where: { id: "camp", userId: "u1" },
    });
    expect(vi.mocked(prisma.contact.findMany).mock.calls[0][0]).toMatchObject({ where: { userId: "u1" } });
    expect(vi.mocked(prisma.suppression.findMany).mock.calls[0][0]).toMatchObject({
      where: { userId: "u1", undoneAt: null },
    });
    const created = vi.mocked(prisma.campaignEnrollment.createMany).mock.calls[0][0] as {
      data: { contactId: string; userId: string }[];
    };
    expect(created.data.map((d) => d.contactId)).toEqual(["a"]);
    expect(created.data.every((d) => d.userId === "u1")).toBe(true);
    expect(r.enrolled).toBe(1);
    expect(r.skipped).toEqual([
      { contactId: "ghost", reason: "not_found" },
      { contactId: "b", reason: "company_cap" },
      { contactId: "s", reason: "suppressed" },
      { contactId: "i", reason: "invalid_email" },
    ]);
  });

  it("refuses another tenant's campaign", async () => {
    vi.mocked(prisma.campaign.findFirst).mockResolvedValue(null as never);
    await expect(
      enrollContacts({ ...reviewer, userId: "u2" }, "camp", { contactIds: ["a"] }),
    ).rejects.toMatchObject({ status: 404 });
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  it("refuses an archived campaign", async () => {
    vi.mocked(prisma.campaign.findFirst).mockResolvedValue({
      id: "camp",
      userId: "u1",
      status: "ARCHIVED",
    } as never);
    await expect(enrollContacts(reviewer, "camp", { contactIds: ["a"] })).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe("campaign status and retries", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lets an agent pause but never activate, resume or archive", async () => {
    vi.mocked(prisma.campaign.findFirst).mockResolvedValue({
      id: "camp",
      userId: "u1",
      status: "ACTIVE",
      revision: 1,
    } as never);
    vi.mocked(prisma.campaignEnrollment.updateMany).mockResolvedValue({ count: 3 });
    vi.mocked(prisma.outboundEmail.updateMany).mockResolvedValue({ count: 2 });
    vi.mocked(prisma.campaign.update).mockResolvedValue({ id: "camp", status: "PAUSED" } as never);
    await expect(setCampaignStatus(delegate, "camp", "PAUSED")).resolves.toMatchObject({ status: "PAUSED" });
    for (const s of ["ACTIVE", "ARCHIVED", "DRAFT"] as const) {
      await expect(setCampaignStatus(delegate, "camp", s)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("archiving cancels unsent drafts and stops active enrollments", async () => {
    vi.mocked(prisma.campaign.findFirst).mockResolvedValue({
      id: "camp",
      userId: "u1",
      status: "ACTIVE",
      revision: 1,
    } as never);
    vi.mocked(prisma.campaignEnrollment.updateMany).mockResolvedValue({ count: 3 });
    vi.mocked(prisma.outboundEmail.updateMany).mockResolvedValue({ count: 2 });
    vi.mocked(prisma.campaign.update).mockResolvedValue({ id: "camp", status: "ARCHIVED" } as never);
    await setCampaignStatus(reviewer, "camp", "ARCHIVED", 1);
    expect(vi.mocked(prisma.outboundEmail.updateMany).mock.calls[0][0]).toMatchObject({
      where: {
        userId: "u1",
        campaignId: "camp",
        OR: [
          { status: { in: ["PENDING_APPROVAL", "APPROVED", "HELD"] } },
          { status: "SENDING", sentAt: null },
        ],
      },
      data: { status: "CANCELLED", approvalStamp: null, reviewRevision: { increment: 1 } },
    });
  });

  it("locks the selected workspace before evaluating a retry and refuses a blank campaign", async () => {
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ requeued: 3, skipped: 6, remaining: 0 }]);
    const r = await retryWrites(reviewer, { reason: "no_tip" });
    expect(r).toEqual({ requeued: 3, skipped: 6, remaining: 0 });
    const [lock, retry] = vi.mocked(prisma.$queryRaw).mock.calls;
    expect(lock[1]).toBe("u1");
    expect(retry.slice(1)).toEqual(expect.arrayContaining(["u1", "no_tip"]));
    await expect(retryWrites(reviewer, { reason: "no_tip", campaignId: "" })).rejects.toMatchObject({
      status: 400,
    });
    expect(vi.mocked(prisma.$queryRaw)).toHaveBeenCalledTimes(2);
  });
});

describe("pure helpers", () => {
  it("pads or trims follow-up gaps to the sequence", () => {
    expect(normalizeFollowUpDays([3, 5], 3)).toEqual([3, 5]);
    expect(normalizeFollowUpDays([3], 4)).toEqual([3, 3, 3]);
    expect(normalizeFollowUpDays([3, 5, 7], 2)).toEqual([3]);
    expect(normalizeFollowUpDays([], 1)).toEqual([]);
  });

  it("folds grouped counts into campaign stats", () => {
    const s = foldStats(
      [
        { status: "ACTIVE", count: 5 },
        { status: "STOPPED", count: 4 },
        { status: "COMPLETED", count: 1 },
      ],
      [
        { stopReason: "reply", count: 1 },
        { stopReason: "meeting_booked", count: 1 },
        { stopReason: "opt_out", count: 1 },
        { stopReason: "no_tip", count: 1 },
      ],
      [
        { status: "SENT", count: 7 },
        { status: "PENDING_APPROVAL", count: 2 },
        { status: "HELD", count: 1 },
      ],
    );
    expect(s).toMatchObject({
      enrolled: 10,
      active: 5,
      stopped: 4,
      completed: 1,
      written: 10,
      sent: 7,
      waitingApproval: 3,
      replied: 2,
      meetings: 1,
      optedOut: 1,
      noTip: 1,
      bounced: 0,
    });
  });
});
