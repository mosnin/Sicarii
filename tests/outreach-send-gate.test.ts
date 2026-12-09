// The deterministic pre-send gate: every rule fires on its own shape, and a
// clean email passes.
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { gateEmail, countWords, type GateInput } from "@/lib/outreach/gate";

const base: GateInput = {
  kind: "COLD",
  subject: "Quick question about Acme's onboarding",
  body: "Hi Jordan,\n\nSaw Acme opened a Denver office last month. We help teams like yours cut onboarding time in half.\n\nWorth a short call next week?\n\nSam",
  toAddr: "jordan@acme.com",
  contact: { email: "Jordan@Acme.com", emailStatus: "verified" },
  sendToRisky: false,
  suppressed: false,
};

const codes = (over: Partial<GateInput>) => gateEmail({ ...base, ...over }).map((i) => i.code);

describe("gateEmail", () => {
  it("passes a clean, verified, plain-text email (recipient match is case-insensitive)", () => {
    expect(gateEmail(base)).toEqual([]);
  });

  it.each([
    ["Hi {{first_name}},"],
    ["Hi {first_name},"],
    ["Hi [Name], how is [Company]?"],
    ["Hi %FIRSTNAME%,"],
  ])("blocks unfilled merge tags: %s", (body) => {
    expect(codes({ body })).toContain("merge_tag");
  });

  it("blocks banned phrases, including curly-quote variants", () => {
    expect(codes({ body: "I hope this email finds you well. More text here." })).toContain("banned_phrase");
    expect(codes({ body: "In today’s fast-paced world we help." })).toContain("banned_phrase");
    expect(codes({ body: "We help teams delve into data." })).toContain("banned_phrase");
  });

  it("does not match banned words inside other words", () => {
    expect(codes({ body: "Our team delved into your docs." })).not.toContain("banned_phrase");
  });

  it("limits subject length to 90 characters", () => {
    expect(codes({ subject: "x".repeat(91) })).toContain("subject_too_long");
    expect(codes({ subject: "x".repeat(90) })).not.toContain("subject_too_long");
  });

  it("limits body to 220 words (250 for replies)", () => {
    const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");
    expect(codes({ body: words(221) })).toContain("body_too_long");
    expect(codes({ body: words(220) })).not.toContain("body_too_long");
    expect(codes({ kind: "REPLY", body: words(240) })).not.toContain("body_too_long");
    expect(codes({ kind: "REPLY", body: words(251) })).toContain("body_too_long");
  });

  it("allows one link, blocks two", () => {
    expect(codes({ body: "See https://acme.com/a" })).not.toContain("too_many_links");
    expect(codes({ body: "See https://acme.com/a and www.acme.com/b" })).toContain("too_many_links");
  });

  it("blocks HTML tags", () => {
    expect(codes({ body: "Hello <b>there</b>" })).toContain("html");
    expect(codes({ body: "If 3 < 5 and 7 > 2 that is fine" })).not.toContain("html");
  });

  it("blocks invisible characters", () => {
    expect(codes({ body: "Hello​there" })).toContain("invisible_chars");
    expect(codes({ subject: "Hi﻿" })).toContain("invisible_chars");
  });

  it("blocks empty subject and body", () => {
    const c = codes({ subject: "  ", body: "" });
    expect(c).toContain("empty_subject");
    expect(c).toContain("empty_body");
  });

  it("blocks a recipient that is not the contact's email, or a contact with none", () => {
    expect(codes({ toAddr: "someone@else.com" })).toContain("recipient_mismatch");
    expect(codes({ contact: { email: null, emailStatus: "verified" } })).toContain("recipient_mismatch");
  });

  it("requires a verified address; risky only when allowed; unknown/guess/invalid/null blocked", () => {
    expect(codes({ contact: { email: base.toAddr, emailStatus: "risky" } })).toContain("undeliverable");
    expect(codes({ contact: { email: base.toAddr, emailStatus: "risky" }, sendToRisky: true })).not.toContain("undeliverable");
    for (const s of ["unknown", "guess", "invalid", null]) {
      expect(codes({ contact: { email: base.toAddr, emailStatus: s } })).toContain("undeliverable");
    }
  });

  it("does not require a verified address for a reply (they wrote to us)", () => {
    expect(codes({ kind: "REPLY", contact: { email: base.toAddr, emailStatus: null } })).not.toContain("undeliverable");
  });

  it("blocks suppressed recipients with the reason", () => {
    const issues = gateEmail({ ...base, suppressed: true, suppressedReason: "email opt_out" });
    expect(issues.find((i) => i.code === "suppressed")?.message).toContain("opt_out");
  });

  it("counts words, ignoring punctuation-only tokens", () => {
    expect(countWords("Hi there - how are you ?")).toBe(5);
  });
});
