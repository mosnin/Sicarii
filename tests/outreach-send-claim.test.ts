// The send engine's exactly-once rules with prisma mocked: the atomic claim,
// a lost claim never sends, a maybe-sent is never retried, follow-ups wait for
// the previous step, the gate holds at send time, the bounce auto pause, and
// autopilot's confirm word and pull-back.
import { describe, it, expect, vi, beforeEach } from "vitest";

const send = vi.fn();
const {attempt,mirror,mandate}=vi.hoisted(()=>({attempt:vi.fn(),mirror:vi.fn(),mandate:vi.fn()}));
vi.mock("@/lib/outreach/reservation",()=>({attemptReservation:attempt,reserveSend:vi.fn()}));
vi.mock("@/lib/outreach/review-policy",()=>({changeAutopilot:mandate}));
vi.mock("@/lib/outreach/send-history",async orig=>({...await orig<typeof import("@/lib/outreach/send-history")>(),mirrorSent:mirror}));
vi.mock("@/lib/sales/live",()=>({announceMail:vi.fn()}));
const compliance = vi.hoisted(()=>vi.fn(async()=>({verdict:"ok_to_email"})));
vi.mock("@/lib/prospecting/compliance",()=>({complianceVerdict:compliance}));

vi.mock("@/lib/prisma", () => {
  const fn = () => vi.fn();
  return {
    prisma: {
      outboundEmail: { updateMany: fn(), findUnique: fn(), findUniqueOrThrow: fn(), findFirst: fn(), findMany: fn(), update: fn(), groupBy: fn(), count: fn() },
      suppression: { findFirst: fn(), count: fn() },
      mailbox: { findUnique: fn(), findFirst: fn(), findMany: fn(), update: fn() },
      mailMessage: { findFirst: fn() },
      contactEmail: { create: fn(), findMany: vi.fn(async () => []) },
      contactSocialMessage: { findMany: vi.fn(async () => []) },
      activity: { create: fn() },
      contact: { update: fn() },
      campaignEnrollment: { findUnique: fn(), update: fn() },
      $transaction: fn(),
    },
  };
});

vi.mock("@/lib/outreach/settings", () => ({
  getOutreachSettings: vi.fn(),
  updateOutreachSettings: vi.fn(async (_u: string, patch: object) => ({ ...patch })),
}));
vi.mock("@/lib/outreach/events", () => ({ emitEvent: vi.fn() }));
vi.mock("@/lib/outreach/providers", async () => {
  const types = await vi.importActual<typeof import("@/lib/outreach/providers/types")>("@/lib/outreach/providers/types");
  class MailAuthError extends Error {}
  return { providerFor: () => ({ send }), MaybeSentError: types.MaybeSentError, MailAuthError };
});

import { prisma } from "@/lib/prisma";
import { getOutreachSettings, updateOutreachSettings } from "@/lib/outreach/settings";
import { MaybeSentError } from "@/lib/outreach/providers/types";
import { bounceRateExceeded, checkBounceRate, claimRow, nextDueAfter, sendOne } from "@/lib/outreach/sender";
import { setAutopilot } from "@/lib/outreach/outbox-operations";

const USER = "user-A";
// Wed 2026-12-09 15:00 UTC = 10:00 New York: inside office hours.
const NOW = new Date(Date.UTC(2026, 11, 9, 15));

const settings = {
  userId: USER,
  sendingPaused: false,
  maxBounceRate: 0.05,
  autopilot: false,
  maxDailySends: 50,
  sendWindowStart: 8,
  sendWindowEnd: 17,
  sendWindowDays: [1, 2, 3, 4, 5],
  defaultTimezone: "America/New_York",
  sendToRisky: false,
  postalAddress: "1 Main St",
  optOutLine: "Reply stop.",
  signatureHtml: null,
  followUps: true,
  followUpDays: [3, 5],
  allowedLinkDomains: [],
  allowedPhones: [],
};

const mailbox = {
  id: "mb1",
  userId: USER,
  provider: "SMTP",
  email: "sam@scalar.dev",
  displayName: "Sam",
  status: "ACTIVE",
  readFailures: 0, lastSyncedAt: NOW, syncPendingSince: null,
  dailyCap: 30,
  warmupStartedAt: null,
  warmupStartSends: 5,
  warmupDailyIncrease: 2,
  campaignIds: [],
  createdAt: NOW,
};

function row(over: Record<string, unknown> = {}) {
  return {
    id: "e1",
    userId: USER,
    contactId: "c1",
    campaignId: null,
    enrollmentId: null,
    mailboxId: null,
    kind: "COLD",
    step: 0,
    status: "SENDING",
    toAddr: "jordan@acme.com",
    subject: "Onboarding at Acme",
    body: "Hi Jordan, worth a short call next week? Sam",
    approvedBy: "human-1",reviewRevision:1,
    threadId: null,
    inReplyTo: null,
    notBefore: null,
    contact: { id: "c1", email: "jordan@acme.com", emailStatus: "verified", timezone: null, location: null, status: "NEW", entity: null },
    ...over,
  };
}

const p = prisma as unknown as {
  outboundEmail: Record<string, ReturnType<typeof vi.fn>>;
  suppression: Record<string, ReturnType<typeof vi.fn>>;
  mailbox: Record<string, ReturnType<typeof vi.fn>>;
  $transaction: ReturnType<typeof vi.fn>;
  [k: string]: unknown;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getOutreachSettings).mockResolvedValue(settings as never);
  p.outboundEmail.updateMany.mockResolvedValue({ count: 1 });
  p.outboundEmail.findUnique.mockResolvedValue(row());
  p.outboundEmail.findFirst.mockResolvedValue(null);
  p.outboundEmail.update.mockResolvedValue({});
  p.outboundEmail.groupBy.mockResolvedValue([]);
  p.suppression.findFirst.mockResolvedValue(null);
  p.mailbox.findFirst.mockResolvedValue(null);
  p.mailbox.findMany.mockResolvedValue([mailbox]);
  p.mailbox.findUnique.mockResolvedValue(mailbox);
  attempt.mockResolvedValue({state:"reserved",mailbox,settings,reservedAt:NOW});
  mirror.mockResolvedValue(true);
  send.mockResolvedValue({ providerMessageId: "<m1@scalar.dev>", threadId: "t1" });
});

describe("claimRow", () => {
  it("claims only an APPROVED, unclaimed row and reports whether this worker won", async () => {
    expect(await claimRow(USER, "e1", NOW)).toBe(true);
    expect(p.outboundEmail.updateMany).toHaveBeenCalledWith({
      where: { id: "e1", userId: USER, status: "APPROVED", claimedAt: null,sentAt:null },
      data: { status: "SENDING", claimedAt: NOW, lastAttemptAt: NOW },
    });
    p.outboundEmail.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await claimRow(USER, "e1", NOW)).toBe(false);
  });
});

describe("sendOne", () => {
  it("holds when eligibility is unknown or the policy service fails", async()=>{
    compliance.mockResolvedValueOnce({verdict:"unknown"}).mockRejectedValueOnce(new Error("service unavailable"));
    for(let i=0;i<2;i++) expect((await sendOne(USER,"e1",settings as never,NOW)).outcome).toBe("held");
    expect(send).not.toHaveBeenCalled();
  });
  it("holds a cold send without sender disclosure",async()=>{
    const result=await sendOne(USER,"e1",{...settings,postalAddress:null} as never,NOW);
    expect(result.outcome).toBe("held");
    expect(send).not.toHaveBeenCalled();
  });

  it("never retries an accepted provider effect after a database error",async()=>{
    p.outboundEmail.updateMany.mockResolvedValueOnce({count:1}).mockRejectedValueOnce(new Error("write lost"));
    const outcome=await sendOne(USER,"e1",settings as never,NOW);
    expect(outcome.outcome).toBe("maybe_sent");
    expect(send).toHaveBeenCalledTimes(1);
    expect(p.outboundEmail.updateMany.mock.calls.map(([x])=>x.data.status)).toEqual(["SENDING","SENT","MAYBE_SENT"]);
  });

  it("holds a late withdrawal before the provider call",async()=>{
    vi.mocked(prisma.contactSocialMessage.findMany).mockResolvedValueOnce([{body:"Stop emailing me. Unsubscribe."}] as never);
    expect((await sendOne(USER,"e1",settings as never,NOW)).outcome).toBe("held");
    expect(send).not.toHaveBeenCalled();
  });
  it("keeps a pending page on another inbox from leaking a send through the active one",async()=>{
    p.mailbox.findFirst.mockResolvedValueOnce({id:"replaying"});
    const r=await sendOne(USER,"e1",settings as never,NOW);
    expect(r.outcome).toBe("waiting");
    expect(r.detail).toMatch(/pending inbox pages/);
    expect(send).not.toHaveBeenCalled();
  });
  it("never sends when another worker holds the claim", async () => {
    p.outboundEmail.updateMany.mockResolvedValueOnce({ count: 0 });
    const r = await sendOne(USER, "e1", settings as never, NOW);
    expect(r.outcome).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends, marks SENT, adds the footer and List-Unsubscribe, and mirrors to the CRM", async () => {
    const r = await sendOne(USER, "e1", settings as never, NOW);
    expect(r.outcome).toBe("sent");
    const msg = send.mock.calls[0][1];
    expect(msg.text).toContain("Reply stop.");
    expect(msg.text).toContain("1 Main St");
    expect(msg.headers["List-Unsubscribe"]).toContain("mailto:sam@scalar.dev");
    expect(p.outboundEmail.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({id:"e1",userId:USER,status:"SENDING",reviewRevision:1}), data: expect.objectContaining({ status: "SENT", providerMessageId: "<m1@scalar.dev>", threadId: "t1", mirrorPending:true }) }),
    );
    expect(attempt).toHaveBeenCalledExactlyOnceWith(USER,expect.objectContaining({id:"e1",reviewRevision:1}),mailbox.id,NOW,false);
    expect(mirror).toHaveBeenCalledExactlyOnceWith(USER,"e1");
  });

  it("an unknown outcome becomes MAYBE_SENT and is never put back to APPROVED", async () => {
    send.mockRejectedValueOnce(new MaybeSentError("timeout"));
    const r = await sendOne(USER, "e1", settings as never, NOW);
    expect(r.outcome).toBe("maybe_sent");
    const statuses = p.outboundEmail.updateMany.mock.calls.map((c) => (c[0] as { data: { status?: string } }).data.status);
    expect(statuses).toContain("MAYBE_SENT");
    expect(statuses).not.toContain("APPROVED");
  });

  it("other errors become FAILED with the message", async () => {
    send.mockRejectedValueOnce(new Error("550 mailbox unavailable"));
    const r = await sendOne(USER, "e1", settings as never, NOW);
    expect(r.outcome).toBe("failed");
    expect(p.outboundEmail.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({id:"e1",userId:USER,status:"SENDING",reviewRevision:1}), data: expect.objectContaining({ status: "FAILED", error: "550 mailbox unavailable" }) });
  });

  it("a follow-up waits until the previous step of its enrollment is SENT", async () => {
    p.outboundEmail.findUnique.mockResolvedValueOnce(row({ kind: "FOLLOW_UP", enrollmentId: "en1", step: 1 }));
    p.outboundEmail.findFirst.mockResolvedValueOnce(null);
    const r = await sendOne(USER, "e1", settings as never, NOW);
    expect(r.outcome).toBe("waiting");
    expect(send).not.toHaveBeenCalled();
    expect(p.outboundEmail.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({id:"e1",userId:USER,status:"SENDING",reviewRevision:1}), data: expect.objectContaining({ status: "APPROVED", claimedAt: null }) });
  });

  it("re-runs the gate at send time and holds a failing email", async () => {
    p.suppression.findFirst.mockResolvedValueOnce({ reason: "opt_out", kind: "EMAIL" });
    const r = await sendOne(USER, "e1", settings as never, NOW);
    expect(r.outcome).toBe("held");
    expect(send).not.toHaveBeenCalled();
    expect(p.outboundEmail.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({id:"e1",userId:USER,status:"SENDING",reviewRevision:1}), data: expect.objectContaining({ status: "HELD", claimedAt: null }) });
  });

  it("outside office hours releases the claim and defers to the next opening", async () => {
    const saturday = new Date(Date.UTC(2026, 11, 12, 15));
    const r = await sendOne(USER, "e1", settings as never, saturday);
    expect(r.outcome).toBe("waiting");
    expect(send).not.toHaveBeenCalled();
    expect(p.outboundEmail.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({id:"e1",userId:USER,status:"SENDING",reviewRevision:1}),
      data: expect.objectContaining({ status: "APPROVED", claimedAt: null, notBefore: new Date(Date.UTC(2026, 11, 14, 13)) }),
    });
  });

  it("a reply is not held by office hours or caps", async () => {
    p.outboundEmail.findUnique.mockResolvedValueOnce(row({ kind: "REPLY", contact: { ...row().contact, emailStatus: null } }));
    const saturday = new Date(Date.UTC(2026, 11, 12, 15));
    const r = await sendOne(USER, "e1", { ...settings, maxDailySends: 0 } as never, saturday);
    expect(r.outcome).toBe("sent");
    expect(send.mock.calls[0][1].headers).toEqual({});
  });

  it("waits when the global daily cap is reached", async () => {
    p.outboundEmail.groupBy.mockResolvedValueOnce([{ mailboxId: "mb1", _count: { _all: 50 } }]);
    const r = await sendOne(USER, "e1", settings as never, NOW);
    expect(r.outcome).toBe("waiting");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("bounce auto pause", () => {
  it("needs at least 10 sends and a rate above the limit", () => {
    expect(bounceRateExceeded(9, 5, 0.05)).toBe(false);
    expect(bounceRateExceeded(10, 1, 0.05)).toBe(true);
    expect(bounceRateExceeded(20, 1, 0.05)).toBe(false);
  });

  it("pauses sending with a reason", async () => {
    p.outboundEmail.count.mockResolvedValueOnce(20);
    p.suppression.count.mockResolvedValueOnce(3);
    expect(await checkBounceRate(USER, settings as never, NOW)).toBe(true);
    expect(updateOutreachSettings).toHaveBeenCalledWith(USER, expect.objectContaining({ sendingPaused: true, sendingPausedReason: expect.stringContaining("3 of 20") }));
  });
});

describe("sequence hook", () => {
  it("next step is due followUpDays[step] days after the send", () => {
    const sent = new Date(Date.UTC(2026, 11, 9));
    expect(nextDueAfter(sent, 0, [3, 5])).toEqual(new Date(Date.UTC(2026, 11, 12)));
    expect(nextDueAfter(sent, 1, [3, 5])).toEqual(new Date(Date.UTC(2026, 11, 14)));
  });
});

describe("autopilot switch", () => {
  it("turning on needs the literal confirm word", async () => {
    await expect(setAutopilot(USER, { on: true },"admin")).rejects.toMatchObject({ status: 400 });
    await expect(setAutopilot(USER, { on: true, confirm: "yes" },"admin")).rejects.toMatchObject({ status: 400 });
    expect(updateOutreachSettings).not.toHaveBeenCalled();
    await setAutopilot(USER, { on: true, confirm: "autopilot" },"admin");
    expect(mandate).toHaveBeenCalledExactlyOnceWith(USER,"admin",true,false);
  });

  it("turning off pulls unsent autopilot approvals back to waiting", async () => {
    mandate.mockResolvedValueOnce({pulledBack:4});
    expect((await setAutopilot(USER,{on:false},"operator")).pulledBack).toBe(4);
    expect(mandate).toHaveBeenCalledExactlyOnceWith(USER,"operator",false,false);
  });
});
