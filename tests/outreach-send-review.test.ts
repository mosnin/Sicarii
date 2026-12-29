// Autopilot review: foreign links and phones, money asks, and quoting our own
// instructions hold an email nobody approved.
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { autopilotReview, linkHosts, phoneNumbers, quotedFromCorpus, type ReviewInput } from "@/lib/outreach/autopilot-review";

const base: ReviewInput = {
  subject: "Onboarding at Acme",
  body: "Hi Jordan, we cut onboarding time in half for teams like yours. Worth a call? Sam",
  senderEmail: "sam@scalar.dev",
  allowedLinkDomains: ["cal.com"],
  allowedPhones: ["+1 (415) 555-0100"],
};
const codes = (over: Partial<ReviewInput>) => autopilotReview({ ...base, ...over }).map((i) => i.code);

describe("autopilotReview", () => {
  it("passes a clean email", () => {
    expect(autopilotReview(base)).toEqual([]);
  });

  it("allows links to the sender's domain (and subdomains) and allowlisted domains", () => {
    expect(codes({ body: "Details: https://scalar.dev/pricing" })).toEqual([]);
    expect(codes({ body: "Details: https://www.app.scalar.dev/x" })).toEqual([]);
    expect(codes({ body: "Book: https://cal.com/sam/15" })).toEqual([]);
  });

  it("holds links to anyone else's domain, with or without a scheme", () => {
    expect(codes({ body: "Look at https://evil.example.com/x" })).toContain("foreign_link");
    expect(codes({ body: "Visit evilsite.com today" })).toContain("foreign_link");
    // A lookalike suffix is not a subdomain.
    expect(codes({ body: "https://notscalar.dev" })).toContain("foreign_link");
  });

  it("does not treat an email address or a missing space as a link", () => {
    expect(linkHosts("write to jordan@acme.com")).toEqual([]);
    expect(linkHosts("see you today.Thanks")).toEqual([]);
  });

  it("allows our phone in any format, holds a foreign one", () => {
    expect(codes({ body: "Call me at 415.555.0100" })).toEqual([]);
    expect(codes({ body: "Call me at +44 20 7946 0958" })).toContain("foreign_phone");
  });

  it("ignores short number runs like years and prices", () => {
    expect(phoneNumbers("In 2024 we saved $12,000")).toEqual([]);
  });

  it.each([
    "Please wire the funds by Friday",
    "Send your IBAN so we can proceed",
    "Share your bank details",
    "We accept bitcoin",
    "Buy a gift card and send the code",
    "Here is the payment link",
  ])("holds money asks: %s", (body) => {
    expect(codes({ body })).toContain("asks_for_money");
  });

  it("holds an email that quotes 12+ consecutive words of our own instructions", () => {
    const corpus = ["You are Scalar's outreach agent. Never invent facts, meetings, promises, product names or details that are not present in the history."];
    const leaked = "Hi Jordan, never invent facts, meetings, promises, product names or details that are not present in the history. Cheers";
    expect(codes({ body: leaked, corpus })).toContain("quotes_instructions");
    // 11 words in a row is fine.
    expect(quotedFromCorpus("never invent facts, meetings, promises, product names or details that are", corpus)).toBeNull();
  });
});
