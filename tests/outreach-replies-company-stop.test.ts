import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  contact: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  outboundEmail: { count: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  campaignEnrollment: { updateMany: vi.fn() },
  mailMessage: { updateMany: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
  mailbox: { findMany: vi.fn() },
  suppression: { upsert: vi.fn() },
  contactEmail: { create: vi.fn() },
  activity: { create: vi.fn() },
  meeting: { create: vi.fn() },
  webhookEndpoint: { findMany: vi.fn().mockResolvedValue([]) },
  outreachSettings: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { companyStopScope, isFreeMailDomain, stopCompanyOnReply, handleInboundMessage } from "@/lib/outreach/reply-handler";

const USER = "user-A";

beforeEach(() => {
  vi.clearAllMocks();
  db.campaignEnrollment.updateMany.mockResolvedValue({ count: 1 });
  db.outboundEmail.updateMany.mockResolvedValue({ count: 2 });
  db.webhookEndpoint.findMany.mockResolvedValue([]);
});

describe("companyStopScope", () => {
  it("uses the entity and a business domain", () => {
    expect(companyStopScope({ contact: { id: "c1", entityId: "e1" }, fromAddr: "Jo@Acme.com", ownDomains: ["scalar.dev"] })).toEqual({ entityId: "e1", domain: "acme.com" });
  });

  it("never uses a free-mail domain or our own domain", () => {
    expect(isFreeMailDomain("gmail.com")).toBe(true);
    expect(companyStopScope({ contact: { id: "c1", entityId: null }, fromAddr: "jo@gmail.com", ownDomains: [] }).domain).toBeNull();
    expect(companyStopScope({ contact: null, fromAddr: "me@scalar.dev", ownDomains: ["scalar.dev"] }).domain).toBeNull();
  });
});

describe("stopCompanyOnReply", () => {
  it("stops the replier with 'reply' and colleagues with 'reply_from_company', tenant scoped", async () => {
    db.contact.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }, { id: "c3" }]);
    const res = await stopCompanyOnReply(USER, { contact: { id: "c1", entityId: "e1" }, fromAddr: "jo@acme.com", ownDomains: ["scalar.dev"] });

    const where = db.contact.findMany.mock.calls[0][0].where;
    expect(where.userId).toBe(USER);
    expect(where.OR).toEqual([{ id: "c1" }, { entityId: "e1" }, { email: { endsWith: "@acme.com", mode: "insensitive" } }]);

    const enrollCalls = db.campaignEnrollment.updateMany.mock.calls.map((c) => c[0]);
    expect(enrollCalls[0]).toMatchObject({ where: { userId: USER, contactId: { in: ["c1"] }, status: "ACTIVE" }, data: { status: "STOPPED", stopReason: "reply" } });
    expect(enrollCalls[1]).toMatchObject({ where: { userId: USER, contactId: { in: ["c2", "c3"] } }, data: { stopReason: "reply_from_company" } });

    const cancel = db.outboundEmail.updateMany.mock.calls[0][0];
    expect(cancel.where).toMatchObject({ userId: USER, contactId: { in: ["c1", "c2", "c3"] }, OR:[{status:{in:["PENDING_APPROVAL","APPROVED","HELD"]}},{status:"SENDING",sentAt:null}], kind: { in: ["COLD", "FOLLOW_UP", "BREAKUP"] } });
    expect(cancel.data.status).toBe("CANCELLED");
    expect(res.contactIds).toEqual(["c1", "c2", "c3"]);
  });

  it("with a free-mail sender, stops only the contact (and their entity)", async () => {
    db.contact.findMany.mockResolvedValue([{ id: "c1" }]);
    await stopCompanyOnReply(USER, { contact: { id: "c1", entityId: null }, fromAddr: "jo@gmail.com", ownDomains: [] });
    expect(db.contact.findMany.mock.calls[0][0].where.OR).toEqual([{ id: "c1" }]);
  });

  it("for a stranger, only stops when Scalar already emailed someone at the domain", async () => {
    db.contact.findMany.mockResolvedValue([{ id: "c9" }]);
    db.outboundEmail.count.mockResolvedValue(0);
    const none = await stopCompanyOnReply(USER, { contact: null, fromAddr: "boss@acme.com", ownDomains: [] });
    expect(none.contactIds).toEqual([]);
    expect(db.campaignEnrollment.updateMany).not.toHaveBeenCalled();

    db.outboundEmail.count.mockResolvedValue(1);
    const some = await stopCompanyOnReply(USER, { contact: null, fromAddr: "boss@acme.com", ownDomains: [] });
    expect(some.contactIds).toEqual(["c9"]);
    expect(db.campaignEnrollment.updateMany.mock.calls.at(-1)![0].data.stopReason).toBe("reply_from_company");
  });

  it("does nothing for a stranger on a free-mail domain", async () => {
    const res = await stopCompanyOnReply(USER, { contact: null, fromAddr: "x@yahoo.com", ownDomains: [] });
    expect(res.contactIds).toEqual([]);
    expect(db.contact.findMany).not.toHaveBeenCalled();
  });
});

describe("handleInboundMessage", () => {
  const settings = { userId: USER, optOutLine: "reply stop", postalAddress: null, formSenders: [], offer: null, defaultTimezone: "UTC", emailRules: null, handoffUrl: null };
  const baseMsg = {
    id: "m1", userId: USER, mailboxId: "mb1", contactId: "c1", direction: "INBOUND", providerMessageId: "p1", threadId: "t1", inReplyTo: null,
    fromAddr: "jo@acme.com", toAddr: "me@scalar.dev", subject: "Re: hello", receivedAt: new Date(), createdAt: new Date(), headers: {},
    intent: null, handledAt: null, needsHuman: false, conversationState: "open",
  };

  beforeEach(() => {
    db.mailMessage.updateMany.mockResolvedValue({ count: 1 });
    db.outreachSettings.findUnique.mockResolvedValue(settings);
    db.mailbox.findMany.mockResolvedValue([{ email: "me@scalar.dev" }]);
    db.contact.findFirst.mockResolvedValue({ id: "c1", userId: USER, entityId: null, status: "CONTACTED", name: "Jo", email: "jo@acme.com", company: "Acme", title: null });
    db.contact.findMany.mockResolvedValue([{ id: "c1" }]);
  });

  it("an opt-out suppresses, stops, never drafts, and is not 'needs you'", async () => {
    db.mailMessage.findUniqueOrThrow.mockResolvedValue({ ...baseMsg, body: "Please remove me from your list.\n\nOn Mon, Dana wrote:\n> hi" });
    const res = await handleInboundMessage(USER, "m1");
    expect(res.intent).toBe("unsubscribe");
    expect(res.needsHuman).toBe(false);
    expect(db.suppression.upsert.mock.calls[0][0].create).toMatchObject({ userId: USER, kind: "EMAIL", value: "jo@acme.com", reason: "opt_out", rule: "en.remove_me", sourceMessageId: "m1" });
    expect(db.outboundEmail.create).not.toHaveBeenCalled();
    const finish = db.mailMessage.update.mock.calls.at(-1)![0];
    expect(finish.data).toMatchObject({ intent: "unsubscribe", optOutRule: "en.remove_me", needsHuman: false });
  });

  it("an out-of-office note is labelled, needs a human, and stops nobody", async () => {
    db.mailMessage.findUniqueOrThrow.mockResolvedValue({ ...baseMsg, subject: "Out of office", headers: { "auto-submitted": "auto-replied" }, body: "Back Monday" });
    const res = await handleInboundMessage(USER, "m1");
    expect(res).toMatchObject({ intent: "ooo", needsHuman: true });
    expect(db.campaignEnrollment.updateMany).not.toHaveBeenCalled();
  });

  it("an escalation gets no draft and goes to the human", async () => {
    db.mailMessage.findUniqueOrThrow.mockResolvedValue({ ...baseMsg, body: "Contact me again and my attorney will hear about it." });
    const res = await handleInboundMessage(USER, "m1");
    expect(res).toMatchObject({ intent: "escalate", needsHuman: true });
    expect(db.outboundEmail.create).not.toHaveBeenCalled();
  });

  it.each(["createdAt","receivedAt"])("stops, but never creates a meeting or automatic handoff on recovery of old %s",async field=>{
    db.mailMessage.findUniqueOrThrow.mockResolvedValue({
      ...baseMsg, [field]:new Date(Date.now()-49*3600000), body:"Great, I booked a time for Friday at 2pm.",
    });
    expect(await handleInboundMessage(USER,"m1")).toEqual({intent:"other",needsHuman:true});
    expect(db.campaignEnrollment.updateMany).toHaveBeenCalled();
    expect(db.outboundEmail.create).not.toHaveBeenCalled();
    expect(db.meeting.create).not.toHaveBeenCalled();
    expect(db.webhookEndpoint.findMany).not.toHaveBeenCalled();
    expect(db.contact.update).not.toHaveBeenCalled();
  });

  it("keeps recovered opt-outs in force after the retry window",async()=>{
    db.mailMessage.findUniqueOrThrow.mockResolvedValue({
      ...baseMsg, createdAt:new Date(0),body:"Please remove me from your list.",
    });
    expect(await handleInboundMessage(USER,"m1")).toEqual({intent:"unsubscribe",needsHuman:false});
    expect(db.suppression.upsert.mock.calls[0][0].create).toMatchObject({value:"jo@acme.com",reason:"opt_out"});
    expect(db.outboundEmail.create).not.toHaveBeenCalled();
    expect(db.campaignEnrollment.updateMany).toHaveBeenCalled();
  });

  it("keeps old forms available for review without importing them",async()=>{
    db.mailMessage.findUniqueOrThrow.mockResolvedValue({
      ...baseMsg, fromAddr:"team@typeform.com", receivedAt:new Date(0),body:"Email: hello@example.test",
    });
    expect(await handleInboundMessage(USER,"m1")).toEqual({intent:"form_lead",needsHuman:true});
    expect(db.contact.findFirst).not.toHaveBeenCalled();
    expect(db.outboundEmail.create).not.toHaveBeenCalled();
  });

  it("skips a message another worker already claimed", async () => {
    db.mailMessage.updateMany.mockResolvedValue({ count: 0 });
    const res = await handleInboundMessage(USER, "m1");
    expect(res.skipped).toBe("already handled");
    expect(db.mailMessage.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});
