// Enrichment accuracy hard rule (AGENTS.md): never attach data for the wrong
// person or company. A candidate is accepted only on a name AND company/domain
// (or title) match, a company is never guessed, and null beats a weak match.
//
// Offline and deterministic: every provider is mocked at its module boundary,
// and Exa is mocked at the HTTP layer so its real matching code runs.
import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({
  contact: null as Record<string, unknown> | null,
  update: vi.fn(),
  exaResults: [] as Array<{ id: string; url: string; title: string; text?: string }>,
  pipe0Email: vi.fn(),
  pipe0Mobile: vi.fn(),
  anymailfinder: vi.fn(),
  bouncer: vi.fn(),
  tavily: vi.fn(),
  providerConfigured: { pipe0: false, anymailfinder: false, bouncer: false },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    contact: {
      findUnique: vi.fn(async () => m.contact),
      update: m.update,
    },
  },
}));
vi.mock("@/lib/crm-operations", async () => ({
  OpError: (await import("@/lib/op-error")).OpError,
}));
vi.mock("@/lib/credits", async () => {
  const f=(await import("./wallet-doubles")).fakeCredits;
  return f(vi.fn().mockResolvedValue(undefined),vi.fn().mockResolvedValue(undefined));
});
vi.mock("@/lib/provenance", () => ({
  CONFIDENCE: {},
  recordProvenance: vi.fn(async () => undefined),
  recordProvenanceBulk: vi.fn(async () => undefined),
}));
// The write runs against the mocked client; the bus is off, so no event is queued.
vi.mock("@/lib/admetos/outbox", () => ({
  queueContactEvent: vi.fn(async () => undefined),
  withEvents: vi.fn(async (write: (tx: unknown) => Promise<unknown>, _queue: unknown, db: unknown) => write(db)),
}));
vi.mock("@/lib/http", () => ({
  fetchWithTimeout: vi.fn(
    async () => new Response(JSON.stringify({ results: m.exaResults }), { status: 200 }),
  ),
}));
vi.mock("@/lib/pipe0", () => ({
  isPipe0Configured: () => m.providerConfigured.pipe0,
  findWorkEmail: m.pipe0Email,
  findMobile: m.pipe0Mobile,
}));
vi.mock("@/lib/explorium", () => ({
  isExploriumConfigured: () => false,
  getPeopleAtCompany: vi.fn(async () => []),
}));
vi.mock("@/lib/providers/anymailfinder", () => ({
  isAnymailfinderConfigured: () => m.providerConfigured.anymailfinder,
  anymailfinderFind: m.anymailfinder,
}));
vi.mock("@/lib/providers/findymail", () => ({
  isFindymailConfigured: () => false,
  findymailFind: vi.fn(),
}));
vi.mock("@/lib/providers/bouncer", () => ({
  isBouncerConfigured: () => m.providerConfigured.bouncer,
  bouncerVerify: m.bouncer,
}));
vi.mock("@/lib/tavily", () => ({
  isTavilyConfigured: () => true,
  tavilySearch: m.tavily,
}));

import { exaFindLinkedIn } from "@/lib/exa";
import { enrichContactField } from "@/lib/contact-enrich";
import { findVerifiedEmail } from "@/lib/enrich/email-waterfall";
import { findContactSocials } from "@/lib/social-find";

const USER = "user-1";

function profile(slug: string, title: string, text = "") {
  return { id: slug, url: `https://www.linkedin.com/in/${slug}`, title, text };
}

function contact(fields: Record<string, unknown>) {
  m.contact = {
    id: "c1",
    userId: USER,
    name: "Jane Doe",
    status: "NEW",
    email: null,
    phone: null,
    linkedin: null,
    twitter: null,
    instagram: null,
    facebook: null,
    company: null,
    title: null,
    website: null,
    location: null,
    entity: null,
    ...fields,
  };
}

beforeEach(() => {
  vi.stubEnv("EXA_API_KEY", "test-exa-key");
  m.exaResults = [];
  m.update.mockReset();
  m.update.mockImplementation(async ({ data }) => ({ ...m.contact, ...data }));
  m.pipe0Email.mockReset();
  m.pipe0Mobile.mockReset();
  m.anymailfinder.mockReset();
  m.bouncer.mockReset();
  m.tavily.mockReset();
  m.providerConfigured = { pipe0: false, anymailfinder: false, bouncer: false };
});

describe("LinkedIn: name AND company", () => {
  it("rejects a same-name stranger at a different company", async () => {
    m.exaResults = [profile("jane-doe-globex", "Jane Doe - VP Sales - Globex", "Jane Doe leads sales at Globex.")];
    expect(await exaFindLinkedIn("Jane Doe", { company: "Acme", title: "VP Sales" })).toBeNull();
  });

  it("rejects a stranger whose company merely contains the company name", async () => {
    m.exaResults = [profile("jane-doe-1", "Jane Doe - Designer at Pineapple Studio")];
    expect(await exaFindLinkedIn("Jane Doe", { company: "Apple" })).toBeNull();
  });

  it("rejects a different person whose name merely contains the name tokens", async () => {
    m.exaResults = [profile("joanne-leeds", "Joanne Leeds - Engineer at Acme")];
    expect(await exaFindLinkedIn("Anne Lee", { company: "Acme" })).toBeNull();
  });

  it("does not guess when the company is missing, even on an exact name match", async () => {
    m.exaResults = [profile("jane-doe", "Jane Doe - Founder at Somewhere")];
    expect(await exaFindLinkedIn("Jane Doe")).toBeNull();
  });

  it("accepts the right person at the right company", async () => {
    m.exaResults = [
      profile("jane-doe-globex", "Jane Doe - VP Sales - Globex"),
      profile("jane-doe-acme", "Jane Doe - VP Sales at Acme"),
    ];
    expect(await exaFindLinkedIn("Jane Doe", { company: "Acme", title: "VP Sales" })).toBe(
      "https://www.linkedin.com/in/jane-doe-acme",
    );
  });

  it("prefers null over a name-and-title match that never mentions the company", async () => {
    m.exaResults = [profile("jane-doe-sales", "Jane Doe - VP Sales", "Sales leader. Open to work.")];
    expect(await exaFindLinkedIn("Jane Doe", { company: "Acme", title: "VP Sales" })).toBeNull();
  });

  it("saves nothing on the contact when only a stranger is found", async () => {
    contact({ company: "Acme", title: "VP Sales" });
    m.exaResults = [profile("jane-doe-globex", "Jane Doe - VP Sales - Globex")];
    await expect(enrichContactField(USER, "c1", "linkedin")).rejects.toMatchObject({ status: 404 });
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe("email and phone: the company domain", () => {
  it("rejects a found email on a different domain", async () => {
    contact({ entity: { domain: "acme.com", website: null, name: "Acme" } });
    m.providerConfigured.pipe0 = true;
    m.pipe0Email.mockResolvedValue({ email: "jane.doe@globex.com" });
    await expect(enrichContactField(USER, "c1", "email")).rejects.toMatchObject({ status: 404 });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("rejects a different company that shares only a two-part suffix", async () => {
    contact({ entity: { domain: "acme.co.uk", website: null, name: "Acme" } });
    m.providerConfigured.pipe0 = true;
    m.pipe0Email.mockResolvedValue({ email: "jane.doe@globex.co.uk" });
    await expect(enrichContactField(USER, "c1", "email")).rejects.toMatchObject({ status: 404 });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("rejects a waterfall email off the company domain", async () => {
    m.providerConfigured.anymailfinder = true;
    m.anymailfinder.mockResolvedValue("jane@acme-corp.com");
    expect(await findVerifiedEmail({ fullName: "Jane Doe", domain: "acme.com" })).toBeNull();
  });

  it("does not guess a domain from a free-text company name or a freemail address", async () => {
    contact({ company: "Acme", email: "jane.doe@gmail.com" });
    m.providerConfigured.pipe0 = true;
    await expect(enrichContactField(USER, "c1", "phone")).rejects.toMatchObject({ status: 400 });
    expect(m.pipe0Mobile).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  });

  it("accepts an email at the company domain", async () => {
    contact({ entity: { domain: "acme.com", website: null, name: "Acme" } });
    m.providerConfigured.pipe0 = true;
    m.pipe0Email.mockResolvedValue({ email: "jane.doe@acme.com" });
    const result = await enrichContactField(USER, "c1", "email");
    expect(result.value).toBe("jane.doe@acme.com");
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ email: "jane.doe@acme.com" }) }),
    );
  });

  it.each([
    {name:"Jane Smith",company_domain:"acme.com",phone:"+15550100"},
    {name:"Emily Doe",company_domain:"acme.com",phone:"+15550100"},
    {name:"Jane Doe",company_domain:"globex.com",phone:"+15550100"},
    {person:{name:"Jane Doe",company_domain:"acme.com"},phone:"+15550100"},
    {name:"Jane Doe",company_domain:"acme.com",phone:"+15550100",mobile:"+15550101"},
    [{name:"Jane Doe",company_domain:"acme.com"},{name:"Emily Doe",company_domain:"acme.com",phone:"+15550100"}]
  ].map(value=>({value})))("rejects mixed or ambiguous phone evidence %#",async({value})=>{
    contact({entity:{domain:"acme.com",website:null,name:"Acme"}});
    m.providerConfigured.pipe0=true;
    m.pipe0Mobile.mockResolvedValue(value);
    await expect(enrichContactField(USER,"c1","phone")).rejects.toMatchObject({status:404});
    expect(m.update).not.toHaveBeenCalled();
  });
  it("accepts one exact phone identity on the employer domain",async()=>{
    contact({entity:{domain:"acme.com",website:null,name:"Acme"}});
    m.providerConfigured.pipe0=true;
    m.pipe0Mobile.mockResolvedValue([{first_name:"Jane",last_name:"Doe",company_domain:"acme.com",mobile:"+15550100"}]);
    expect((await enrichContactField(USER,"c1","phone")).value).toBe("+15550100");
  });
  it("prefers null over a phone record that is not about this person", async () => {
    contact({ entity: { domain: "acme.com", website: null, name: "Acme" } });
    m.providerConfigured.pipe0 = true;
    m.pipe0Mobile.mockResolvedValue({ person: { name: "Someone Else" }, mobile: "+15550100" });
    await expect(enrichContactField(USER, "c1", "phone")).rejects.toMatchObject({ status: 404 });
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe("social profiles: only verified ones are saved", () => {
  it("returns a same-name stranger as a candidate and saves nothing", async () => {
    contact({ company: "Apple" });
    m.tavily.mockResolvedValue([
      { url: "https://www.linkedin.com/in/jane-doe-2", title: "Jane Doe - Pineapple Studio", content: "Designer" },
    ]);
    const result = await findContactSocials(USER, "c1");
    expect(result.saved).toEqual({});
    expect(result.candidates[0]?.verified).toBe(false);
    expect(m.update).not.toHaveBeenCalled();
  });

  it("saves a profile that matches name and company", async () => {
    contact({ company: "Acme" });
    m.tavily.mockResolvedValue([
      { url: "https://www.linkedin.com/in/jane-doe", title: "Jane Doe - VP Sales at Acme", content: "" },
    ]);
    const result = await findContactSocials(USER, "c1");
    expect(result.saved).toEqual({ linkedin: "https://www.linkedin.com/in/jane-doe" });
  });
});
