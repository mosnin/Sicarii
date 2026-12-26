// Twilio: the request signature (checked against Twilio's documented example),
// opt-out keywords, and what a STOP reply does (revoke + suppress, drafts
// dropped, no re-grant on START).

import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  textFindFirst: vi.fn(),
  textCreate: vi.fn(),
  textDeleteMany: vi.fn(),
  contactFindFirst: vi.fn(),
  consentCreate: vi.fn(),
  suppressionUpsert: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    textMessage: { findFirst: db.textFindFirst, create: db.textCreate, deleteMany: db.textDeleteMany },
    contact: { findFirst: db.contactFindFirst },
    consentRecord: { create: db.consentCreate },
    suppression: { upsert: db.suppressionUpsert },
    webhookEndpoint: { findMany: async () => [] },
  },
}));
vi.mock("@/lib/outreach/settings", () => ({
  getOutreachSettings: async () => ({ senderCountry: "US", defaultTimezone: "America/New_York" }),
}));

import { classifyKeyword, receiveText, twilioSignature, verifyTwilioSignature } from "@/lib/channels/texting";

describe("Twilio signature", () => {
  // Twilio's own documented example (auth token 12345).
  const url = "https://mycompany.com/myapp.php?foo=1&bar=2";
  const params = { CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" };

  it("matches Twilio's documented value", () => {
    expect(twilioSignature("12345", url, params)).toBe("0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
  });

  it("verifies against any of the candidate URLs and rejects tampering", () => {
    const sig = twilioSignature("12345", url, params);
    expect(verifyTwilioSignature("12345", sig, ["https://internal/x", url], params)).toBe(true);
    expect(verifyTwilioSignature("12345", sig, [url], { ...params, Digits: "9999" })).toBe(false);
    expect(verifyTwilioSignature("54321", sig, [url], params)).toBe(false);
    expect(verifyTwilioSignature("12345", null, [url], params)).toBe(false);
  });
});

describe("keywords", () => {
  it("treats the carrier opt-out words as STOP, whole message only", () => {
    for (const w of ["STOP", "stop", " Stop. ", "STOPALL", "unsubscribe", "Cancel", "END", "quit"]) expect(classifyKeyword(w)).toBe("stop");
    expect(classifyKeyword("please stop texting me")).toBeNull();
    expect(classifyKeyword("can we end the call early")).toBeNull();
    expect(classifyKeyword("START")).toBe("start");
  });
});

describe("receiveText", () => {
  beforeEach(() => {
    for (const f of Object.values(db)) f.mockReset();
    db.textFindFirst.mockResolvedValue(null);
    db.textCreate.mockResolvedValue({ id: "t1" });
    db.contactFindFirst.mockResolvedValue({ id: "c1" });
    db.textDeleteMany.mockResolvedValue({ count: 1 });
  });

  it("on STOP appends a revoke, suppresses the number and drops waiting drafts", async () => {
    const r = await receiveText("u1", { MessageSid: "SM1", From: "+14155550132", Body: "STOP" });
    expect(r).toMatchObject({ stored: true, keyword: "stop" });
    expect(db.consentCreate.mock.calls[0][0].data).toMatchObject({ userId: "u1", phone: "+14155550132", state: "revoked", source: "reply_stop" });
    expect(db.suppressionUpsert.mock.calls[0][0].create).toMatchObject({ userId: "u1", kind: "PHONE", value: "+14155550132", reason: "opt_out" });
    expect(db.textDeleteMany.mock.calls[0][0].where).toMatchObject({ userId: "u1", phone: "+14155550132", status: "draft" });
  });

  it("on START stores the text and never grants consent by itself", async () => {
    const r = await receiveText("u1", { MessageSid: "SM2", From: "+14155550132", Body: "START" });
    expect(r).toMatchObject({ stored: true, keyword: "start" });
    expect(db.consentCreate).not.toHaveBeenCalled();
    expect(db.suppressionUpsert).not.toHaveBeenCalled();
  });

  it("is idempotent on Twilio's MessageSid", async () => {
    db.textFindFirst.mockResolvedValue({ id: "t0" });
    const r = await receiveText("u1", { MessageSid: "SM1", From: "+14155550132", Body: "STOP" });
    expect(r).toMatchObject({ stored: false, duplicate: true });
    expect(db.textCreate).not.toHaveBeenCalled();
    expect(db.consentCreate).not.toHaveBeenCalled();
  });
});
