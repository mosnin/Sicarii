import { randomBytes, randomUUID } from "node:crypto";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { saveCompany } from "@/lib/sales/research-company";
import { workEmails } from "@/lib/sales/work-email";
import { agentPeople } from "@/lib/sales/research-agent";
import { checkResearchTarget } from "@/lib/sales/research-access";
import { candidates } from "@/lib/sales/candidates";
import { accept, review } from "@/lib/sales/research-review";
import {
  configureResearch,
  fingerprint,
  history,
  reconcileResearch,
  researchSummary,
  reserve,
  settle,
  withResearchCaller,
} from "@/lib/sales/research-ledger";
import { sweepResearch } from "@/lib/sales/research-sweep";
import { finishResearch, purgeResearchResults, readMatches, runPaid } from "@/lib/sales/research-execution";
import type { ResearchAnswer, ResearchRequest } from "@/lib/admetos/research";

const ref = () => "rsr_" + randomUUID().replaceAll("-", "");
const issuer = "https://accounts.example.test";
const match = {
  full_name: "Alex Green",
  work_email: "alex@acme.test",
  company_domain: "acme.test",
  job_title: "Editor",
};
const payload = (rows: unknown[] = [match], costMicros = 800, id = ref()) => ({
  result: { tool: "treg.people.enrich", output: { people: rows, private: "must never cache raw fields" } },
  receipt: { id, costMicros },
});
const req: ResearchRequest = {
  method: "POST",
  path: "/v1/catalog/call",
  body: {
    tool: "treg.people.enrich",
    arguments: { domain: "acme.test", full_name: "Alex Green" },
    maxCostMicros: 2000,
  },
};
const incoming = async (): Promise<ResearchAnswer> => ({ ok: true, value: payload() });
const unique = () => randomUUID().replaceAll("-", "");
const org = () => "org_" + unique();
const policy = { revision: 0, dailyMicros: 6000, agentDailyMicros: 4000, maxCallMicros: 2000 };
const query = { mode: "source" as const, domain: "acme.test", maxCostMicros: 2000 };

describe("research identity and replay", () => {
  it("drops both sides of ambiguous matches and unverifiable addresses", () => {
    const other = { ...match, full_name: "Morgan Green" };
    expect(candidates(payload([match, other]), query).people).toEqual([]);
    expect(
      candidates(payload([match, ...Array(22).fill({}), other]), {
        ...query,
        mode: "enrich",
        fullName: "Alex Green",
      }).people,
    ).toEqual([]);
    expect(candidates(payload([match, { ...match, work_email: "a.green@acme.test" }]), query).people).toEqual(
      [],
    );
    expect(
      candidates(payload([match, { ...match, company_domain: "other.test" }]), query).people,
    ).toHaveLength(1);
    expect(candidates(payload([match, match]), query).people).toHaveLength(1);
    expect(
      candidates(payload([{ ...match, work_email: "a@other.test" }]), query).people[0].email,
    ).toBeUndefined();
    expect(candidates(payload([other]), { ...query, mode: "enrich", fullName: "Alex Green" }).people).toEqual(
      [],
    );
  });
  it("canonicalizes object order while binding array order, price and actor", () => {
    expect(fingerprint({ b: 1, a: { x: 1, y: 2 } })).toEqual(fingerprint({ a: { y: 2, x: 1 }, b: 1 }));
    expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]));
    expect(fingerprint({ cap: 200 })).not.toBe(fingerprint({ cap: 100 }));
    expect(() => fingerprint({ s: "z".repeat(1300000) })).toThrow(/Narrow/);
  });
  it("does not reach the paid provider without the verified actor", async () => {
    const call = vi.fn(incoming);
    await expect(runPaid("w", "o", req, undefined, call)).rejects.toMatchObject({ status: 403 });
    await expect(
      withResearchCaller({ userId: "wrong", actor: "human:h" }, () =>
        runPaid("w", "o", req, undefined, call),
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(call).not.toHaveBeenCalled();
  });
});

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("research against disposable PostgreSQL", () => {
  let userId: string, orgId: string;
  const admin = () => ({ userId, actor: "human:" + userId });
  const machine = () => ({ userId, actor: "mcp:admetos:agt_" + unique() });
  const input = (requestKey = unique()) => ({
    orgId,
    requestKey,
    operation: "research_web",
    ceilingMicros: 2000,
    fingerprint: fingerprint(req),
  });
  const paid = (
    key?: string,
    dispatch: (r: ResearchRequest) => Promise<ResearchAnswer> = incoming,
    q = req,
  ) => withResearchCaller(admin(), () => runPaid(userId, orgId, q, key, dispatch));
  const get = async (id: string) => prisma.salesResearchRequest.findUniqueOrThrow({ where: { id } });
  beforeEach(async () => {
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    vi.stubEnv("ADMETOS_EVENTS_URL", "https://events.example.test");
    vi.stubEnv("ADMETOS_CLIENT_ID", "scalar");
    vi.stubEnv("ADMETOS_CLIENT_SECRET", "fixture");
    vi.stubEnv("SCALAR_RESEARCH_CACHE_KEY", randomBytes(32).toString("base64"));
    orgId = org();
    userId = (
      await prisma.user.create({ data: { clerkId: "sim-" + unique(), email: unique() + "@fixture.test" } })
    ).id;
    await prisma.admetosWorkspace.create({ data: { workspaceId: userId, issuer, orgId } });
    await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await prisma.admetosOutbox.deleteMany({ where: { orgId } });
    await prisma.suppression.deleteMany({ where: { userId } });
    const saved = await prisma.contact.findMany({ where: { userId }, select: { id: true } });
    await prisma.fieldProvenance.deleteMany({
      where: { recordType: "contact", recordId: { in: saved.map((c) => c.id) } },
    });
    const entities = await prisma.entity.findMany({ where: { userId }, select: { id: true } });
    await prisma.fieldProvenance.deleteMany({
      where: { recordType: "entity", recordId: { in: entities.map((e) => e.id) } },
    });
    await prisma.user.delete({ where: { id: userId } });
  });
  const account = {
    name: "Acme",
    domain: "acme.test",
    country: "US",
    employees: "10-20",
    industry: "Robotics",
  };
  const bill = async (
    tool: string,
    args: Record<string, unknown>,
    output: unknown,
    costMicros = 740,
    key = unique(),
  ) => {
    const request = { ...req, body: { tool, arguments: args, maxCostMicros: 1000 } };
    const response = {
      result: { tool, output: { output, raw: { token: "raw is excluded" } } },
      receipt: { id: ref(), costMicros },
    };
    const value = await paid(key, async () => ({ ok: true, value: response }), request);
    return {
      value,
      key,
      id: value.operationId,
      approve: { id: value.operationId, position: 0 as const, confirmed: true as const },
    };
  };
  const confirmAccount = () => bill("treg.companies.enrich", { domain: account.domain }, account);
  const pair = async () => {
    const firm = await confirmAccount();
    const { entityId } = await saveCompany(admin(), firm.approve);
    const person = await paid();
    const approval = { id: person.operationId, position: 0, confirmed: true as const };
    const employer = { requestId: firm.id, entityId };
    return { firm, person, approval, employer, linked: { ...approval, employer } };
  };
  it("binds one reviewed contact to one company and emits one canonical relationship", async () => {
    const { firm, person, employer, linked, approval } = await pair();
    expect(await review(admin(), person.operationId)).toMatchObject({
      employer: { ...employer, name: account.name, domain: account.domain },
    });
    await expect(accept(machine(), linked)).rejects.toMatchObject({ status: 403 });
    const results = await Promise.all(Array.from({ length: 12 }, () => accept(admin(), linked)));
    expect(results.filter((row) => !row.replayed)).toHaveLength(1);
    const contactId = results[0].contactId;
    expect(results.every((row) => row.contactId === contactId && row.entityId === employer.entityId)).toBe(
      true,
    );
    expect(await prisma.contact.findUnique({ where: { id: contactId } })).toMatchObject({
      userId,
      name: match.full_name,
      company: account.name,
      entityId: employer.entityId,
    });
    expect(await prisma.salesResearchImport.findMany({ where: { requestId: approval.id } })).toMatchObject([
      { contactId, companyId: employer.entityId, companyRequestId: employer.requestId },
    ]);
    const proof = await get(firm.id);
    const provenance = await prisma.fieldProvenance.findMany({
      where: { recordType: "contact", recordId: contactId },
    });
    expect(provenance).toHaveLength(6);
    expect(provenance.filter((row) => ["entityId", "company"].includes(row.field))).toMatchObject([
      { source: "treg", retrievedAt: proof.createdAt, verifiedAt: expect.any(Date) },
      { source: "treg", retrievedAt: proof.createdAt, verifiedAt: expect.any(Date) },
    ]);
    const notes = await prisma.activity.findMany({
      where: { userId, contactId, entityId: employer.entityId },
    });
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toContain(proof.receiptId);
    expect(notes[0].body).toContain((await get(approval.id)).receiptId);
    const urn = "urn:admetos:scalar:company:" + employer.entityId;
    const events = await prisma.admetosOutbox.findMany({ where: { orgId } });
    expect(events).toHaveLength(1);
    expect(events[0].envelope).toMatchObject({
      orgid: orgId,
      data: { object: { organization: { urn } }, links: [{ rel: "part_of", urn }] },
    });
    expect(JSON.stringify(events)).not.toContain(proof.receiptId);
    expect(await prisma.campaignEnrollment.count({ where: { contactId } })).toBe(0);
    await expect(accept(admin(), approval)).rejects.toMatchObject({ status: 409 });
    await prisma.contact.update({ where: { id: contactId }, data: { entityId: null } });
    await expect(accept(admin(), linked)).rejects.toMatchObject({ status: 409 });
    expect((await prisma.contact.findUnique({ where: { id: contactId } }))?.entityId).toBeNull();
  });
  it("keeps a standalone approval independent and refuses a changed replay", async () => {
    const { linked, approval } = await pair();
    const { contactId } = await accept(admin(), approval);
    await expect(accept(admin(), linked)).rejects.toMatchObject({ status: 409 });
    expect(await prisma.contact.findUnique({ where: { id: contactId } })).toMatchObject({
      entityId: null,
      company: null,
    });
    expect(await review(admin(), approval.id)).not.toHaveProperty("employer");
  });
  it("rejects substituted IDs, another organization, another employer and client supplied fields", async () => {
    const { linked, employer, approval } = await pair();
    for (const invalid of [
      { ...employer, entityId: randomUUID() },
      { ...employer, requestId: randomUUID() },
      { ...employer, requestId: approval.id },
    ])
      await expect(accept(admin(), { ...linked, employer: invalid })).rejects.toMatchObject({ status: 409 });
    const wrong = { ...employer, name: "Different" };
    await expect(accept(admin(), { ...linked, employer: wrong })).rejects.toThrow();
    const elsewhere = await bill(
      "treg.people.enrich",
      { domain: "other.test", full_name: match.full_name },
      {
        people: [{ ...match, company_domain: "other.test", work_email: "alex@other.test" }],
      },
    );
    await expect(accept(admin(), { ...elsewhere.approve, employer })).rejects.toMatchObject({ status: 409 });
    await prisma.salesResearchRequest.update({ where: { id: employer.requestId }, data: { orgId: org() } });
    expect(await review(admin(), approval.id)).not.toHaveProperty("employer");
    await expect(accept(admin(), linked)).rejects.toMatchObject({ status: 409 });
    expect(await prisma.contact.count({ where: { userId } })).toBe(0);
  });
  it.each([
    "domain",
    "name",
    "website",
    "archived",
    "duplicate",
    "deleted",
    "expired",
    "suppressed",
    "seal",
    "source",
  ])("withdraws the company choice on %s and leaves no partial contact", async (cause) => {
    const { employer, linked } = await pair();
    const where = { id: employer.entityId };
    const request = { id: employer.requestId };
    if (cause === "deleted") await prisma.entity.delete({ where });
    else if (cause === "duplicate")
      await prisma.entity.create({
        data: { userId, name: "Different", website: "HTTPS://www.acme.test/about" },
      });
    else if (cause === "expired")
      await prisma.salesResearchRequest.update({ where: request, data: { purgeAt: new Date(0) } });
    else if (cause === "seal")
      await prisma.salesResearchRequest.update({ where: request, data: { sealedResult: null } });
    else if (cause === "suppressed")
      await prisma.suppression.create({
        data: { userId, kind: "EMAIL", value: match.work_email, reason: "manual" },
      });
    else
      await prisma.entity.update({
        where,
        data:
          cause === "archived"
            ? { status: "ARCHIVED" }
            : { [cause]: cause === "website" ? "https://other.test" : "other.test" },
      });
    expect(await review(admin(), linked.id)).not.toHaveProperty("employer");
    await expect(accept(admin(), linked)).rejects.toMatchObject({ status: 409 });
    expect(await prisma.contact.count({ where: { userId } })).toBe(0);
    expect(await prisma.salesResearchImport.count({ where: { requestId: linked.id } })).toBe(0);
    expect(await prisma.admetosOutbox.count({ where: { orgId } })).toBe(0);
  });
  it("keeps company discovery separate from an authorized exact-domain import", async () => {
    const source = await bill(
      "treg.companies.search",
      { industry: "Robotics", limit: 3 },
      { companies: [account] },
      0,
    );
    const original = await review(admin(), source.id);
    expect("companies" in original && original.companies).toEqual([account]);
    await expect(saveCompany(admin(), source.approve)).rejects.toMatchObject({ status: 409 });
    const proof = await confirmAccount();
    await expect(saveCompany(machine(), proof.approve)).rejects.toMatchObject({ status: 403 });
    await expect(accept(admin(), proof.approve)).rejects.toMatchObject({ status: 409 });
    const results = await Promise.all(Array.from({ length: 12 }, () => saveCompany(admin(), proof.approve)));
    expect(new Set(results.map((r) => r.entityId)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    const entityId = results[0].entityId;
    expect(await prisma.entity.count({ where: { userId } })).toBe(1);
    expect(await prisma.contact.count({ where: { userId } })).toBe(0);
    expect(await prisma.fieldProvenance.count({ where: { recordId: entityId, source: "treg" } })).toBe(6);
    expect(await prisma.activity.count({ where: { userId, entityId, kind: "note" } })).toBe(1);
    expect((await review(admin(), proof.id)).imports).toEqual([{ position: 0, entityId }]);
    expect((await history(admin(), { state: "matches" })).items[0]._count.accounts).toBe(1);
    const again = await confirmAccount();
    await expect(saveCompany(admin(), again.approve)).rejects.toMatchObject({ status: 409 });
    expect((await review(admin(), again.id)).imports).toEqual([{ position: 0, entityId }]);
    await prisma.entity.delete({ where: { id: entityId } });
    await prisma.fieldProvenance.deleteMany({ where: { recordId: entityId } });
    await expect(saveCompany(admin(), proof.approve)).rejects.toMatchObject({ status: 409 });
    expect(await prisma.entity.count({ where: { userId } })).toBe(0);
  });
  it("detects a conflicting legacy website and rechecks domain suppression before approval", async () => {
    const proof = await confirmAccount();
    const other = await prisma.entity.create({
      data: { userId, name: "A different company", website: "https://www.acme.test/about" },
    });
    await expect(saveCompany(admin(), proof.approve)).rejects.toMatchObject({ status: 409 });
    expect((await review(admin(), proof.id)).unavailable).toMatchObject([{ position: 0 }]);
    await prisma.entity.delete({ where: { id: other.id } });
    await prisma.suppression.create({
      data: { userId, kind: "DOMAIN", value: "acme.test", reason: "manual" },
    });
    expect(JSON.stringify(await review(admin(), proof.id))).not.toContain("acme.test");
    await expect(saveCompany(admin(), proof.approve)).rejects.toMatchObject({ status: 409 });
    expect(await prisma.entity.count({ where: { userId } })).toBe(0);
  });
  it("returns an independently billed work address and verdict, never imports from a verdict", async () => {
    const tool = "treg.people.email.find";
    const args = { domain: "acme.test", full_name: "Alex Green" };
    const proof = await bill(
      tool,
      args,
      { email: match.work_email, verified: true, confidence: 0.97, first_name: "Alex", last_name: "Green" },
      940,
    );
    const replay = await bill(tool, args, { email: "other@acme.test", verified: true }, 940, proof.key);
    const q = { mode: "find" as const, domain: args.domain, fullName: args.full_name, maxCostMicros: 1000 };
    expect(replay.value.replayed).toBe(true);
    expect(JSON.stringify(replay.value)).not.toContain("raw is excluded");
    expect(workEmails(replay.value, q).people).toEqual(workEmails(proof.value, q).people);
    expect(await review(admin(), proof.id)).toMatchObject({
      people: [{ name: args.full_name, email: match.work_email }],
      confidence: 0.97,
    });
    const check = await bill(
      "treg.people.email.verify",
      { email: match.work_email },
      { valid: true, status: "accept_all" },
      700,
    );
    expect(await review(admin(), check.id)).toMatchObject({
      verification: { email: match.work_email, status: "catch_all" },
      people: [],
    });
    await expect(accept(admin(), check.approve)).rejects.toMatchObject({ status: 409 });
    expect(await researchSummary(admin(), true)).toMatchObject({ spent: 1640 });
    const created = await accept(admin(), proof.approve);
    await prisma.contact.update({ where: { id: created.contactId }, data: { name: "Another Name" } });
    await expect(accept(admin(), proof.approve)).rejects.toMatchObject({ status: 409 });
    await prisma.suppression.create({
      data: { userId, kind: "EMAIL", value: match.work_email, reason: "manual" },
    });
    expect(JSON.stringify(await review(admin(), proof.id))).not.toContain(match.work_email);
    await expect(review(admin(), check.id)).rejects.toMatchObject({ status: 409 });
    await expect(checkResearchTarget(admin(), undefined, match.work_email)).rejects.toMatchObject({
      status: 409,
    });
  });
  it("rechecks the exact actor and suppression at display time, even on replay", async () => {
    const actor = machine();
    await configureResearch(admin(), policy);
    const key = unique();
    const run = () => withResearchCaller(actor, () => runPaid(userId, orgId, req, key, incoming));
    const preview = candidates(await run(), { ...query, mode: "enrich", fullName: match.full_name });
    expect((await agentPeople(actor, preview)).people[0].email).toEqual(match.work_email);
    await expect(agentPeople(machine(), preview)).rejects.toMatchObject({ status: 403 });
    await expect(
      agentPeople(actor, { ...preview, receipt: { ...preview.receipt, costMicros: 1 } }),
    ).rejects.toMatchObject({ status: 403 });
    await prisma.suppression.create({
      data: { userId, kind: "EMAIL", value: match.work_email, reason: "manual" },
    });
    const hidden = await agentPeople(actor, candidates(await run(), query));
    expect(hidden).toMatchObject({ people: [], withheld: 1, replayed: true });
    expect(JSON.stringify(hidden)).not.toContain(match.work_email);
    await prisma.suppression.create({
      data: { userId, kind: "DOMAIN", value: match.company_domain, reason: "manual" },
    });
    await expect(checkResearchTarget(actor, match.company_domain)).rejects.toMatchObject({ status: 409 });
    await prisma.outreachSettings.upsert({
      where: { userId },
      create: { userId, agentAccessEnabled: false },
      update: { agentAccessEnabled: false },
    });
    await expect(agentPeople(actor, preview)).rejects.toMatchObject({ status: 403 });
  });
  it("preserves positions when a sourced list has a full name and explicit row count", async () => {
    const tool = "treg.people.search";
    const request = {
      ...req,
      body: {
        tool,
        maxCostMicros: 1000,
        arguments: { company_domain: "acme.test", full_name: match.full_name, limit: 1 },
      },
    };
    const people = [{ ...match, full_name: "Other Name", work_email: "other@acme.test" }, match];
    const call = vi.fn(
      async (): Promise<ResearchAnswer> => ({
        ok: true,
        value: {
          result: { tool, output: { output: { people }, raw: people } },
          receipt: { id: ref(), costMicros: 0 },
        },
      }),
    );
    const key = unique();
    const q = { ...query, fullName: match.full_name, limit: 1 };
    const first = candidates(await paid(key, call, request), q);
    const repeat = candidates(await paid(key, call, request), q);
    const reopened = await review(admin(), first.operationId!);
    expect(first.people[0].email).toEqual(match.work_email);
    expect(repeat.people).toEqual(first.people);
    expect("people" in reopened && reopened.people).toEqual(first.people);
    expect(call).toHaveBeenCalledTimes(1);
    expect(await accept(admin(), { id: first.operationId!, position: 0, confirmed: true })).toHaveProperty(
      "contactId",
    );
    expect((await prisma.contact.findMany({ where: { userId } })).map((c) => c.email)).toEqual([
      match.work_email,
    ]);
  });
  it("holds a response for another route even if the envelope includes a receipt", async () => {
    const p = payload();
    p.result.tool = "treg.people.search";
    await expect(paid(unique(), async () => ({ ok: true, value: p }))).rejects.toMatchObject({ status: 502 });
    const row = await prisma.salesResearchRequest.findFirstOrThrow({ where: { userId } });
    expect(row).toMatchObject({ state: "uncertain", sealedResult: null });
  });
  it("serializes 48 parallel reservations, carries outstanding holds across midnight, and caps humans too", async () => {
    await expect(reserve(machine(), input())).rejects.toMatchObject({ status: 403 });
    const policies = await Promise.allSettled([
      configureResearch(admin(), policy),
      configureResearch(admin(), policy),
    ]);
    expect(policies.filter((p) => p.status === "fulfilled")).toHaveLength(1);
    const settled = await Promise.allSettled(Array.from({ length: 48 }, () => reserve(machine(), input())));
    const held = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value.row] : []));
    expect(held).toHaveLength(2);
    for (const status of settled)
      if (status.status === "rejected") expect(status.reason).toMatchObject({ status: 409 });
    await prisma.salesResearchRequest.updateMany({
      where: { userId },
      data: { createdAt: new Date(Date.now() - 86400000) },
    });
    const ticket = await reserve(admin(), input());
    await expect(reserve(admin(), input())).rejects.toMatchObject({ status: 409 });
    expect(await researchSummary(admin(), true)).toMatchObject({
      remaining: 0,
      agentRemaining: 0,
      held: 6000,
      spent: 0,
      unresolved: 3,
    });
    await settle(held[0], { state: "settled", costMicros: 200, receiptId: ref() });
    await settle(ticket.row, { state: "settled", costMicros: 800, receiptId: ref() });
    expect(await researchSummary(admin(), true)).toMatchObject({
      remaining: 3200,
      agentRemaining: 2000,
      held: 2000,
      spent: 800,
      unresolved: 1,
    });
    expect(await researchSummary(machine())).toEqual({
      from: expect.any(Date),
      maxCallMicros: 2000,
      agentRemaining: 2000,
    });
    expect(await prisma.salesResearchDecision.count({ where: { userId, action: "limits" } })).toBe(1);
  });
  it("authorizes once per key across replicas, including a lost reply", async () => {
    const call = vi.fn(async () => {
      throw Error("disconnected");
    });
    const key = unique();
    await Promise.allSettled(Array.from({ length: 16 }, () => paid(key, call)));
    expect(call).toHaveBeenCalledTimes(1);
    const row = await prisma.salesResearchRequest.findFirstOrThrow({ where: { userId } });
    expect(row).toMatchObject({ state: "uncertain", reason: "connection_lost", costMicros: null });
    expect(JSON.stringify(row)).not.toContain(key);
    await expect(reserve(machine(), { ...input(key), operation: row.operation })).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      paid(key, call, { ...req, body: { tool: "different", maxCostMicros: 2000 } }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await researchSummary(admin(), true)).toMatchObject({ held: 2000, spent: 0 });
    const q = { id: row.id, evidence: "billing.case-981", costMicros: 800, confirmed: true as const };
    await expect(reconcileResearch(admin(), { ...q, costMicros: 2100 })).rejects.toMatchObject({
      status: 409,
    });
    const attempts = await Promise.allSettled([reconcileResearch(admin(), q), reconcileResearch(admin(), q)]);
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(await researchSummary(admin(), true)).toMatchObject({ held: 0, spent: 800 });
    expect(await prisma.salesResearchDecision.count({ where: { userId, operation: q.id } })).toBe(1);
    await expect(paid(key, call)).rejects.toMatchObject({ status: 409 });
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("uses only verified cached fields, imports once and never grants consent to send", async () => {
    const call = vi.fn(incoming);
    const first = await paid(undefined, call);
    const repeat = await paid(undefined, call);
    expect(repeat).toMatchObject({ replayed: true, operationId: first.operationId });
    expect(call).toHaveBeenCalledTimes(1);
    const row = await get(first.operationId);
    expect(row.sealedResult).toBeTruthy();
    expect(JSON.stringify([row, await history(admin(), { state: "all" })])).not.toMatch(
      /Alex|Green|acme|private/,
    );
    expect(JSON.stringify(repeat)).not.toContain("must never");
    expect(readMatches({ ...row, id: randomUUID() })).toBeNull();
    const proof = await review(admin(), row.id);
    expect("people" in proof && proof.people).toEqual([
      { name: "Alex Green", domain: "acme.test", title: "Editor", email: "alex@acme.test" },
    ]);
    expect(await prisma.contact.count({ where: { userId } })).toBe(0);
    const q = { id: row.id, position: 0, confirmed: true as const };
    await expect(accept(machine(), q)).rejects.toMatchObject({ status: 403 });
    await prisma.suppression.create({
      data: { userId, kind: "DOMAIN", value: "acme.test", reason: "manual" },
    });
    await expect(accept(admin(), q)).rejects.toMatchObject({ status: 409 });
    await prisma.suppression.deleteMany({ where: { userId } });
    const added = await Promise.all(Array.from({ length: 6 }, () => accept(admin(), q)));
    expect(new Set(added.map((r) => r.contactId)).size).toBe(1);
    expect(added.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await prisma.contact.count({ where: { userId, source: "treg" } })).toBe(1);
    const details = await prisma.fieldProvenance.findMany({
      where: { recordType: "contact", recordId: added[0].contactId, source: "treg" },
    });
    expect(details).toHaveLength(4);
    expect(details.find((d) => d.field === "email")?.verifiedAt).toBeNull();
    expect(await prisma.activity.count({ where: { contactId: added[0].contactId, kind: "note" } })).toBe(1);
    expect(await prisma.campaignEnrollment.count({ where: { contactId: added[0].contactId } })).toBe(0);
    expect(await prisma.admetosOutbox.count({ where: { orgId } })).toBe(1);
    expect(await prisma.salesResearchImport.count({ where: { requestId: q.id } })).toBe(1);
    const other = await paid("new-check");
    expect((await review(admin(), other.operationId)).imports).toMatchObject([
      { contactId: added[0].contactId, position: 0 },
    ]);
    await prisma.contact.update({ where: { id: added[0].contactId }, data: { name: "Different Person" } });
    expect((await review(admin(), other.operationId)).imports).toHaveLength(0);
    expect((await review(admin(), other.operationId)).unavailable).toMatchObject([{ position: 0 }]);
    await expect(accept(admin(), { ...q, id: other.operationId })).rejects.toMatchObject({ status: 409 });
    await prisma.salesResearchRequest.update({ where: { id: row.id }, data: { purgeAt: new Date(0) } });
    await expect(review(admin(), row.id)).rejects.toMatchObject({ status: 404 });
    await purgeResearchResults();
    expect((await get(row.id)).sealedResult).toBeNull();
    expect(await paid(undefined, call)).toMatchObject({ replayed: true, outputUnavailable: true });
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("requires a valid terminal receipt for the same org and task", async () => {
    const id = "rtk_" + unique();
    const q: ResearchRequest = {
      method: "POST",
      path: "/v1/tasks",
      body: { processor: "base", input: "synthetic research" },
    };
    const start = { id, state: "running", receipt: { id: ref(), costMicros: 0 } };
    const created = await paid("task", async () => ({ ok: true, value: start }), q);
    expect(await researchSummary(admin(), true)).toMatchObject({ held: 10000, spent: 0 });
    const done = { id, state: "completed", receipt: { id: ref(), costMicros: 9100 } };
    await finishResearch(userId, org(), id, done);
    await finishResearch(userId, orgId, id, { ...done, id: "other" });
    expect((await get(created.operationId)).state).toBe("running");
    await prisma.salesResearchRequest.update({
      where: { id: created.operationId },
      data: { pollAfter: new Date(0) },
    });
    const check = vi.fn(async (uid: string, task: string) => {
      await Promise.all([finishResearch(uid, orgId, task, done), finishResearch(uid, orgId, task, done)]);
      return done;
    });
    await Promise.all([sweepResearch(check), sweepResearch(check)]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(await get(created.operationId)).toMatchObject({
      polls: 1,
      pollAfter: null,
      startReceiptId: start.receipt.id,
    });
    expect(await researchSummary(admin(), true)).toMatchObject({ held: 0, spent: 9100 });
    expect((await get(created.operationId)).receiptId).toBe(done.receipt.id);
  });
  it("releases explicit refusals and keeps anomalous receipts reserved", async () => {
    const first = payload();
    await paid("first", async () => ({ ok: true, value: first }));
    await expect(paid("second", async () => ({ ok: true, value: first }))).rejects.toMatchObject({
      status: 409,
    });
    await expect(paid("excess", async () => ({ ok: true, value: payload([], 2001) }))).rejects.toMatchObject({
      status: 502,
    });
    await expect(
      paid("empty", async () => ({
        ok: false,
        status: 402,
        code: "insufficient_funds",
        message: "Insufficient funds.",
      })),
    ).rejects.toMatchObject({ status: 402, wallet: "admetos" });
    expect(await researchSummary(admin(), true)).toMatchObject({ held: 4000, spent: 800, unresolved: 2 });
    expect((await history(admin(), { state: "pending" })).items).toHaveLength(2);
  });
  it("rejects stale authorization and never spends in the wrong organization", async () => {
    await expect(reserve(admin(), { ...input(), orgId: org() })).rejects.toMatchObject({ status: 403 });
    await prisma.teamMember.updateMany({ where: { userId }, data: { role: "member" } });
    await expect(configureResearch(admin(), policy)).rejects.toMatchObject({ status: 403 });
    const call = vi.fn(incoming);
    await expect(paid("denied", call)).rejects.toMatchObject({ status: 403 });
    expect(call).not.toHaveBeenCalled();
    await expect(history(admin(), { state: "all" })).rejects.toMatchObject({ status: 403 });
  });
  it("pages a busy ledger without gaps even when timestamps tie", async () => {
    const stamp = new Date();
    await prisma.salesResearchRequest.createMany({
      data: Array.from({ length: 61 }, (_, i) => ({
        userId,
        orgId,
        actorHash: unique(),
        keyHash: unique(),
        operation: "research_web",
        fingerprint: unique(),
        policyVersion: 1,
        ceilingMicros: 10,
        delegated: true,
        state: i === 0 ? "uncertain" : "settled",
        createdAt: stamp,
      })),
    });
    const ids = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await history(admin(), { state: "all", cursor });
      page.items.forEach((i) => ids.add(i.id));
      cursor = page.next ?? undefined;
    } while (cursor);
    expect(ids.size).toBe(61);
    expect((await history(admin(), { state: "pending" })).items).toHaveLength(1);
    await expect(history(admin(), { state: "all", cursor: randomUUID() })).rejects.toMatchObject({
      status: 400,
    });
  });
});
