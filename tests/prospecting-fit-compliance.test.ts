// Deterministic fit score with reasons, and the compliance rule table,
// country inference and unknown-retry schedule.
import { describe, it, expect } from "vitest";
import { computeFit } from "@/lib/prospecting/fit";
import { countryFromDomain, countryFromLocation, lookupVerdict, RULES, stricter, COMPLIANCE_DISCLAIMER } from "@/lib/prospecting/compliance-rules";
import { inferRecipientCountry, isFresh, nextRetry, UNKNOWN_FIRST_RETRY_MS, UNKNOWN_NEXT_RETRY_MS } from "@/lib/prospecting/compliance";

describe("computeFit", () => {
  const base = {
    entity: { name: "Acme Plumbing", industry: "Plumbing and drain repair", description: "Residential plumbing contractor" },
    productContext: "We sell scheduling software to plumbing and HVAC contractors",
    contacts: [] as { title?: string | null; email?: string | null; emailStatus?: string | null }[],
    signals: [] as { code: string; num: number | null }[],
    confirmedCodes: ["RUNNING_GOOGLE_ADS", "NO_ONLINE_BOOKING", "HIRING_ROLE", "OPEN_ROLES", "BLOG_STALE", "NO_SCHEMA_MARKUP"],
  };

  it("adds up every component and explains each point", () => {
    const { score, reasons } = computeFit({
      ...base,
      contacts: [{ title: "Owner", email: "maria@acme.com", emailStatus: "verified" }],
      signals: [
        { code: "HIRING_ROLE", num: 1 },
        { code: "RUNNING_GOOGLE_ADS", num: 1 },
        { code: "NO_ONLINE_BOOKING", num: 1 },
        { code: "BLOG_STALE", num: 20 },
        { code: "NO_SCHEMA_MARKUP", num: 1 },
      ],
    });
    expect(score).toBe(100);
    expect(reasons.reduce((n, r) => n + r.points, 0)).toBe(100);
    expect(reasons.find((r) => r.label.startsWith("Matches your ICP"))?.points).toBe(20);
    expect(reasons.find((r) => r.label.startsWith("Decision maker"))?.points).toBe(30);
  });

  it("is deterministic and scores email tiers", () => {
    const risky = computeFit({ ...base, contacts: [{ title: "Technician", emailStatus: "risky", email: "x@a.com" }] });
    expect(risky).toEqual(computeFit({ ...base, contacts: [{ title: "Technician", emailStatus: "risky", email: "x@a.com" }] }));
    expect(risky.reasons.find((r) => r.label.startsWith("Risky"))?.points).toBe(12);
    const guess = computeFit({ ...base, contacts: [{ emailStatus: "guess" }] });
    expect(guess.reasons.find((r) => r.label.startsWith("Guessed"))?.points).toBe(5);
  });

  it("ignores unconfirmed and cleared signals; open roles alone give 5", () => {
    const { reasons } = computeFit({
      ...base,
      confirmedCodes: ["OPEN_ROLES"],
      signals: [
        { code: "RUNNING_GOOGLE_ADS", num: 1 },
        { code: "OPEN_ROLES", num: 4 },
        { code: "HIRING_ROLE", num: 0 },
      ],
    });
    expect(reasons.find((r) => r.label === "Has open roles")?.points).toBe(5);
    expect(reasons.some((r) => r.label.startsWith("Signals"))).toBe(false);
  });

  it("no product context means no ICP points", () => {
    const { reasons } = computeFit({ ...base, productContext: null });
    expect(reasons[0]).toEqual({ label: "No product context saved to compare against", points: 0 });
  });
});

describe("compliance rules", () => {
  it("covers about 14 jurisdictions with a disclaimer", () => {
    expect(RULES.length).toBeGreaterThanOrEqual(14);
    expect(COMPLIANCE_DISCLAIMER).toMatch(/not legal advice/i);
  });

  it("US to US is opt-out based", () => {
    expect(lookupVerdict({ senderCountry: "US", recipientCountry: "US", individual: false }).verdict).toBe("ok_to_email");
  });

  it("Canada needs consent, both as recipient and as sender", () => {
    expect(lookupVerdict({ senderCountry: "US", recipientCountry: "CA", individual: false }).verdict).toBe("consent_needed");
    expect(lookupVerdict({ senderCountry: "CA", recipientCountry: "US", individual: false }).verdict).toBe("consent_needed");
  });

  it("UK: corporate ok, sole traders need consent", () => {
    expect(lookupVerdict({ senderCountry: "US", recipientCountry: "GB", individual: false }).verdict).toBe("ok_to_email");
    expect(lookupVerdict({ senderCountry: "US", recipientCountry: "GB", individual: true }).verdict).toBe("consent_needed");
  });

  it("EU varies: Germany consent, France B2B ok", () => {
    expect(lookupVerdict({ senderCountry: "US", recipientCountry: "DE", individual: false }).verdict).toBe("consent_needed");
    expect(lookupVerdict({ senderCountry: "US", recipientCountry: "FR", individual: false }).verdict).toBe("ok_to_email");
  });

  it("unknown country or no rule means unknown; sanctions block", () => {
    expect(lookupVerdict({ senderCountry: "US", recipientCountry: null, individual: false }).verdict).toBe("unknown");
    expect(lookupVerdict({ senderCountry: "US", recipientCountry: "BR", individual: false }).verdict).toBe("unknown");
    expect(lookupVerdict({ senderCountry: "US", recipientCountry: "IR", individual: false }).verdict).toBe("blocked");
  });

  it("stricter wins", () => {
    expect(stricter("ok_to_email", "unknown")).toBe("unknown");
    expect(stricter("consent_needed", "unknown")).toBe("consent_needed");
    expect(stricter("blocked", "ok_to_email")).toBe("blocked");
  });
});

describe("recipient country", () => {
  it("reads locations", () => {
    expect(countryFromLocation("Berlin, Germany")).toBe("DE");
    expect(countryFromLocation("Austin, TX 78701")).toBe("US");
    expect(countryFromLocation("Toronto, ON")).toBe("CA");
    expect(countryFromLocation("San Diego, CA 92101")).toBe("US");
    expect(countryFromLocation("Vancouver, BC V6B 1A1, Canada")).toBe("CA");
    expect(countryFromLocation("Somewhere, CA")).toBeNull(); // California or Canada: don't guess
    expect(countryFromLocation("Remote")).toBeNull();
  });

  it("reads ccTLDs but not generic TLDs", () => {
    expect(countryFromDomain("acme.co.uk")).toBe("GB");
    expect(countryFromDomain("acme.de")).toBe("DE");
    expect(countryFromDomain("acme.com")).toBeNull();
    expect(countryFromDomain("acme.io")).toBeNull();
  });

  it("prefers contact location, then company, then TLD; ignores free mail", () => {
    expect(inferRecipientCountry({ contactLocation: "Paris, France", entityLocation: "Berlin, Germany", email: "a@b.de" })).toEqual({ country: "FR", source: "contact_location" });
    expect(inferRecipientCountry({ entityLocation: "Berlin, Germany", email: "a@b.fr" })).toEqual({ country: "DE", source: "company_location" });
    expect(inferRecipientCountry({ email: "a@b.fr" })).toEqual({ country: "FR", source: "email_tld" });
    expect(inferRecipientCountry({ email: "someone@gmx.de" })).toEqual({ country: null, source: null });
  });
});

describe("cache schedule", () => {
  const now = new Date(Date.UTC(2026, 11, 9, 12));
  it("retries unknown after 6h, then daily", () => {
    expect(nextRetry("unknown", now, null)!.getTime() - now.getTime()).toBe(UNKNOWN_FIRST_RETRY_MS);
    expect(nextRetry("unknown", now, { verdict: "unknown", retryAt: now })!.getTime() - now.getTime()).toBe(UNKNOWN_NEXT_RETRY_MS);
    expect(nextRetry("ok_to_email", now, null)).toBeNull();
  });
  it("known verdicts stay fresh 30 days", () => {
    expect(isFresh({ verdict: "ok_to_email", checkedAt: new Date(now.getTime() - 29 * 86_400_000), retryAt: null }, now)).toBe(true);
    expect(isFresh({ verdict: "ok_to_email", checkedAt: new Date(now.getTime() - 31 * 86_400_000), retryAt: null }, now)).toBe(false);
    expect(isFresh({ verdict: "unknown", checkedAt: now, retryAt: new Date(now.getTime() - 1) }, now)).toBe(false);
  });
});
