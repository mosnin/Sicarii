import { describe, it, expect, vi } from "vitest";
import {
  accountArguments,
  accountLookup,
  accountQuery,
  companies,
  websiteHost,
} from "@/lib/sales/account-matches";
import { workEmails, deliveryVerdict, emailOutput, emailArguments, emailQuery } from "@/lib/sales/work-email";
import { accounts, addresses } from "@/lib/sales/treg";
import { agentCatalog } from "@/lib/sales/research-agent";

const company = {
  name: "Acme",
  domain: "acme.test",
  industry: "Engineering",
  employees: "50-100",
  country: "US",
};
const contact = {
  email: "alex@acme.test",
  first_name: "Alex",
  last_name: "Green",
  verified: true,
  confidence: 0.98,
};
const source = { mode: "source" as const, industry: "Engineering", maxCostMicros: 1000 };
const find = { mode: "find" as const, domain: "acme.test", fullName: "Alex Green", maxCostMicros: 1000 };
const verify = { mode: "verify" as const, email: "alex@acme.test", maxCostMicros: 1000 };
const receipt = { id: "rsr_test_live_fixture", costMicros: 700 };
function response(output: unknown, tool = "treg.companies.enrich") {
  return { receipt, result: { tool, output: { output, raw: { company, contact }, _treg: "hidden" } } };
}
describe("Treg accounts", () => {
  it("applies the public filter contract and no implicit filters", () => {
    const query = accountLookup.parse({
      ...source,
      country: "us",
      technology: "CAD",
      employeesMin: 7,
      employeesMax: 120,
      limit: 3,
    });
    const args = accountArguments(query);
    expect(args).toEqual({
      industry: "Engineering",
      country: "US",
      technology: "CAD",
      employees_min: 7,
      employees_max: 120,
      limit: 3,
    });
    expect(accountQuery("treg.companies.search", args, 1000)).toEqual(query);
    expect(accountQuery("treg.companies.search", { ...args, ignored: true }, 1000)).toBeNull();
    expect(accountQuery("treg.companies.search", { name: "Acme" }, 1000)).toBeNull();
    expect(accountQuery("treg.companies.enrich", { domain: "acme.test", name: "Other" }, 1000)).toBeNull();
    expect(() => accountArguments({ ...query, employeesMin: 140 })).toThrow(/headcount/);
    expect(websiteHost("https://www.acme.test/results")).toBe("acme.test");
    expect(websiteHost("https://bad@acme.test/")).toBe("");
  });
  it("excludes aliases with competing names and retains only agreeing facts", () => {
    const result = (rows: unknown[]) => companies(response({ companies: rows }), source).companies;
    expect(result([company, { ...company, name: "Other Company" }])).toEqual([]);
    expect(result([company, { ...company, website: "https://another.test" }])).toEqual([]);
    expect(result([company, { ...company, industry: "Retail", employees: "1+" }])).toEqual([
      { name: "Acme", domain: "acme.test", country: "US" },
    ]);
    expect(
      result([
        { name: "Acme" },
        { domain: "acme.test" },
        { ...company, domain: "acme" },
        { ...company, website: "mailto:sales@acme.test" },
      ]),
    ).toEqual([]);
    expect(
      result([
        { ...company, employees: 38, emails: ["another@example.test"], phone: "ignored", address: "private" },
      ]),
    ).toEqual([{ ...company, employees: "38" }]);
    expect(result(Array(1001).fill(company))).toEqual([]);
    expect(companies(response({ companies: [company] }), { ...source, name: "Other" }).companies).toEqual([]);
    expect(
      companies(response(company), { mode: "enrich", domain: "another.test", maxCostMicros: 1000 }).companies,
    ).toEqual([]);
  });
  it("describes prior to any paid lookup and caps the correct endpoint", async () => {
    const catalogDescribe = vi.fn(async (_user: string, id: string) => ({
      id,
      kind: "routed",
      method: "POST",
      callable: true,
      costMicros: 740,
    }));
    const catalogCall = vi.fn(async (_user: string, { tool }: { tool: string }) =>
      response(tool.startsWith("treg.companies.") ? company : contact, tool),
    );
    const port = { catalogDescribe, catalogCall };
    const enriched = await accounts(
      "u",
      { mode: "enrich", domain: "acme.test", maxCostMicros: 740, requestKey: "abc" },
      port,
    );
    expect(enriched.companies).toEqual([company]);
    expect(catalogCall).toHaveBeenCalledWith("u", {
      tool: "treg.companies.enrich",
      arguments: { domain: "acme.test" },
      maxCostMicros: 740,
      requestKey: "abc",
    });
    await expect(addresses("u", { ...find, maxCostMicros: 700 }, port)).rejects.toMatchObject({
      status: 409,
    });
    expect(catalogCall).toHaveBeenCalledTimes(1);
    expect((await addresses("u", find, port)).people[0].email).toBe(contact.email);
    expect(catalogCall).toHaveBeenCalledWith("u", {
      tool: "treg.people.email.find",
      arguments: { domain: "acme.test", full_name: "Alex Green" },
      maxCostMicros: 1000,
    });
  });
});
describe("Treg work addresses", () => {
  it("does not invent a name or attach by an address alone", () => {
    for (const row of [
      null,
      { email: contact.email, verified: true },
      { ...contact, verified: false },
      { ...contact, verified: "true" },
      { ...contact, confidence: 0 },
      { ...contact, confidence: 2 },
      { ...contact, email: "alex@acme.test.org" },
      { ...contact, last_name: "Greene" },
      { ...contact, full_name: "Alex Green", last_name: "White" },
      { ...contact, domain: "other.test" },
      { ...contact, company_domain: "external.test" },
    ]) {
      expect(workEmails(response(row), find).people).toEqual([]);
    }
    const first = workEmails(response(contact), find);
    expect(first).toMatchObject({
      people: [{ email: contact.email, name: find.fullName, domain: find.domain }],
      confidence: 0.98,
      providerChecked: true,
    });
    expect(workEmails(response(emailOutput(first)), find)).toEqual(first);
    expect(emailQuery("treg.people.email.find", emailArguments(find), 1000)).toEqual(find);
    expect(emailQuery("treg.people.email.verify", emailArguments(verify), 1000)).toEqual(verify);
    expect(emailQuery("treg.people.email.find", { full_name: "A B" }, 1000)).toBeNull();
    expect(
      emailQuery("treg.people.email.verify", { email: contact.email, domain: "acme.test" }, 1000),
    ).toBeNull();
  });
  it("keeps mailbox delivery evidence separate from contact identity", () => {
    for (const [verdict, status] of [
      [{ valid: true, status: "valid" }, "valid"],
      [{ valid: true, status: "accept_all" }, "catch_all"],
      [{ valid: false, status: "invalid" }, "invalid"],
      [{ valid: false, status: "valid" }, "unknown"],
      [{ valid: true, status: "invalid" }, "unknown"],
      [{ valid: true, status: "unknown" }, "unknown"],
      [{ valid: true }, "unknown"],
      [{ valid: true, status: "valid", email: "other@acme.test" }, "unknown"],
    ] as const) {
      expect(deliveryVerdict(verdict, contact.email)).toEqual(status);
      const first = workEmails(response(verdict), verify);
      expect(first).toMatchObject({ people: [], verification: { email: verify.email, status } });
      expect(workEmails(response(emailOutput(first)), verify)).toEqual(first);
    }
  });
  it("refuses unsupported inputs even when the caller uses catalog_call", async () => {
    await expect(
      agentCatalog("x", {
        tool: "treg.people.email.find",
        arguments: { full_name: "Alex Green" },
        maxCostMicros: 1000,
      }),
    ).rejects.toThrow(/sales_email/);
    await expect(
      agentCatalog("x", {
        tool: "treg.companies.search",
        arguments: { industry: "Robotics", silentlyDropped: true },
        maxCostMicros: 1000,
      }),
    ).rejects.toThrow(/sales_accounts/);
  });
});
