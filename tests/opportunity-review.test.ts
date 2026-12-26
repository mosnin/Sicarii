import { describe, expect, it, vi } from "vitest";
import { confirmedResponseIdentity, TELLME_RESPONSE_SUBMITTED } from "@/lib/admetos/intake";
import { responseGrant } from "@/lib/admetos/attribution";
import { reviewInput, validateDecision } from "@/lib/opportunity-review";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const now = new Date("2026-06-08T00:00:00Z");
const respondent = { email: "buyer@example.test", name: "Renée Carter", company: "Acme, Inc." };
const contact = { id: "a", name: "Renee Carter", company: "ACME" };
const grant = { reference: "93de74d2-a102-47fe-bb2e-fab542132a20", purpose: "attribution", granted: true, policyVersion: "v1" };
const event = {
  id: "one", type: TELLME_RESPONSE_SUBMITTED, source: "adm://tellme", orgid: "org",
  subject: "urn:admetos:tellme:response:example", time: "2026-06-07T00:00:00Z", data: { attribution: grant },
};
const decision = {
  expectedRevision: 0, decision: "qualified", fit: true, evidence: "email:m1",
  agreed: true, nextStep: "demo", dueAt: "2026-06-09T00:00:00Z",
};

describe("campaign response identity", () => {
  it("accepts a complete new respondent or exactly one compatible email candidate", () => {
    expect(confirmedResponseIdentity(respondent, [])).toBe(true);
    expect(confirmedResponseIdentity(respondent, [contact])).toBe(true);
  });
  it.each([{ company: "" }, { name: "   " }, { email: "missing" }])("requires complete input %o", patch => {
    expect(confirmedResponseIdentity({ ...respondent, ...patch }, [])).toBe(false);
  });
  it("retains meaningful differences across scripts", () => {
    const buyer = { ...respondent, name: "林 偉", company: "東京" };
    expect(confirmedResponseIdentity(buyer, [{ id: "c", name: buyer.name, company: buyer.company }])).toBe(true);
    expect(confirmedResponseIdentity({ ...respondent, name: "Lee 林" }, [{ ...contact, name: "Lee 陳" }])).toBe(false);
  });
  it("declines ambiguous email matches even if just one name matches", () => {
    const other = { ...contact, id: "b", name: "Other" };
    expect(confirmedResponseIdentity(respondent, [contact, other])).toBe(false);
    expect(confirmedResponseIdentity(respondent, [other])).toBe(false);
    expect(confirmedResponseIdentity(respondent, [{ ...contact, company: null }])).toBe(false);
  });
  it("uses the time and reference from a complete grant", () => {
    expect(responseGrant(event, +now)).toEqual({
      reference: grant.reference, occurredAt: new Date(event.time), policy: "v1", responseUrn: event.subject,
    });
  });
  it.each([{ granted: false }, { granted: "true" }, { purpose: "outreach" }, { reference: "bad" },
    { policyVersion: "" }, { extra: "private" }])("refuses ambiguous permission %o", patch => {
    expect(responseGrant({ ...event, data: { attribution: { ...grant, ...patch } } }, +now)).toBeNull();
  });
  it.each([{ time: "2027-01-01T12:00:00Z" }, { time: undefined }, { source: "adm://other" },
    { subject: "urn:admetos:tellme:form:example" }, { data: {} }])("checks provenance %o", patch => {
    expect(responseGrant({ ...event, ...patch }, +now)).toBeNull();
  });
});

describe("review evidence", () => {
  it("permits confirmed qualification and a later withdrawal", () => {
    validateDecision(reviewInput.parse(decision), now);
    validateDecision(reviewInput.parse({ expectedRevision: 1, decision: "pending", fit: false }), now);
  });
  it.each([{ agreed: false }, { fit: false }, { dueAt: undefined }, { dueAt: now.toISOString() },
    { nextStep: undefined }, { evidence: undefined }, { decision: "pending", objection: "price", evidence: undefined }])(
    "requires support for each decision %o", patch => {
      expect(() => validateDecision(reviewInput.parse({ ...decision, ...patch }), now)).toThrow();
    });
  it.each([{ expectedRevision: -1 }, { expectedRevision: true }, { objection: "free text" },
    { evidence: "https://example.test" }, { agreed: "true" }, { actorId: "someone" }])("refuses %o", patch => {
    expect(reviewInput.safeParse({ ...decision, ...patch }).success).toBe(false);
  });
});
