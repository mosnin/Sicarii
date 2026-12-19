import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { committeeHistory, importPurchases, openOpportunity, setCommittee } from "@/lib/opportunities";
import { recordReview } from "@/lib/opportunity-review";
import { opportunityEvidence, opportunityPeople } from "@/lib/commercial-reads";
import { removePipelineEntry } from "@/lib/field-operations";
import { updatePipelineEntry } from "@/lib/deal-updates";
import { pipelineForecast } from "@/lib/pipeline-forecast";

const local = process.env.SCALAR_TEST_DB === "1" &&
  process.env.POSTGRES_PRISMA_URL === "postgresql://scalar@127.0.0.1:55488/scalar_test";
describe.runIf(local)("Commercial writes on an isolated upgraded PostgreSQL database", () => {
  const owner = randomUUID(), other = randomUUID(), pipeline = randomUUID(), buyer = randomUUID();
  const colleague = randomUUID(), outsider = randomUUID(), primary = randomUUID();
  const request = { contactId: buyer, name: "Renewal", key: randomUUID() };
  beforeAll(async () => {
    await prisma.user.createMany({ data: [owner, other].map(id => ({ id, clerkId: id, email: id + "@example.test" })) });
    await prisma.contact.createMany({ data: [buyer, colleague, outsider].map(id => ({
      id, name: "Sample", tags: [], userId: id === outsider ? other : owner,
    })) });
    await prisma.pipeline.create({ data: { id: pipeline, userId: owner, name: "Test" } });
    await prisma.pipelineEntry.create({ data: { id: primary, pipelineId: pipeline, userId: owner, contactId: buyer } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } });
    await prisma.$disconnect();
  });

  it("keeps imports unique and creates exactly one additional opportunity on concurrent retries", async () => {
    const imported = await prisma.pipelineEntry.createMany({
      data: [{ pipelineId: pipeline, userId: owner, contactId: buyer }], skipDuplicates: true,
    });
    expect(imported.count).toBe(0);
    const results = await Promise.all([0, 1].map(() => openOpportunity(owner, pipeline, request)));
    expect(results.filter(r => r.created)).toHaveLength(1);
    expect(results[0].entry.id).toEqual(results[1].entry.id);
    expect(results[0].entry.id).not.toBe(primary);
    await expect(openOpportunity(owner, pipeline, { ...request, name: "Expansion" })).rejects.toMatchObject({ status: 409 });
    await expect(openOpportunity(other, pipeline, request)).rejects.toMatchObject({ status: 404 });
    await expect(openOpportunity(owner, pipeline, { ...request, contactId: outsider })).rejects.toMatchObject({ status: 404 });
  });

  it("isolates membership, preserves removals and rejects stale concurrent edits", async () => {
    const save = (members: unknown[], expectedRevision = 0) => setCommittee(owner, owner, primary, { expectedRevision, members });
    const role = { contactId: colleague, role: "champion" };
    await expect(save([{ ...role, contactId: outsider }])).rejects.toMatchObject({ status: 404 });
    await expect(save([role, role])).rejects.toMatchObject({ status: 422 });
    const results = await Promise.allSettled([save([role]), save([role])]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    await save([], 1);
    const state = await committeeHistory(owner, primary);
    expect(state.history.map(h => h.members)).toEqual([[], [role]]);
    await expect(committeeHistory(other, primary)).rejects.toMatchObject({ status: 404 });
    const projection = await opportunityPeople(owner, primary);
    expect(projection.history[0].members).toEqual([]);
    expect(JSON.stringify(projection)).not.toContain("Sample");
    await expect(opportunityPeople(other, primary)).rejects.toMatchObject({ status: 404 });
    const second = await openOpportunity(owner, pipeline, request);
    expect((await committeeHistory(owner, second.entry.id)).history).toEqual([]);
  });

  it("prevents the same proof from qualifying two simultaneous purchases", async () => {
    const second = await openOpportunity(owner, pipeline, request);
    const email = await prisma.contactEmail.create({ data: { contactId: buyer, direction: "INBOUND",
      sentAt: new Date(Date.now() - 60000), body: "Send the contract" } });
    const input = { decision: "qualified", evidence: "email:" + email.id, fit: true, agreed: true,
      expectedRevision: 0, nextStep: "contract", dueAt: new Date(Date.now() + 86400000).toISOString() };
    const results = await Promise.allSettled([primary, second.entry.id].map(id => recordReview(owner, owner, id, input)));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    const reviews = await Promise.all([primary, second.entry.id].map(id => opportunityEvidence(owner, id)));
    expect(reviews.every(r => r.pipelineId === pipeline)).toBe(true);
    expect(reviews.filter(r => r.current?.decision === "qualified")).toHaveLength(1);
    expect(JSON.stringify(reviews)).not.toMatch(/Send the contract|actorId|responseId|excerpt/);
    await expect(opportunityEvidence(other, primary)).rejects.toMatchObject({ status: 404 });
    const forecast = await pipelineForecast(owner, pipeline);
    expect(forecast.queue).toHaveLength(2);
    expect(forecast.queue.filter(item => item.due)).toHaveLength(1);
    await expect(pipelineForecast(other, pipeline)).rejects.toMatchObject({ status: 404 });
  });

  it("keeps claimed proof scoped across pipelines while honoring a new stop everywhere", async () => {
    const contactId = randomUUID(), secondPipeline = randomUUID();
    await prisma.contact.create({ data: { id: contactId, name: "Buyer", userId: owner, tags: [] } });
    await prisma.pipeline.create({ data: { id: secondPipeline, name: "Other", userId: owner } });
    const open = async (id: string) => (await openOpportunity(owner, id, { ...request, key: randomUUID(), contactId })).entry.id;
    const a = await open(pipeline), b = await open(secondPipeline);
    const message = (body: string, age: number) => prisma.contactEmail.create({ data: {
      contactId, direction: "INBOUND", sentAt: new Date(Date.now() - age), body,
    } });
    const proof = await message("Send the contract", 50000);
    const input = { decision: "qualified", evidence: "email:" + proof.id, fit: true, agreed: true,
      expectedRevision: 0, nextStep: "contract", dueAt: new Date(Date.now() + 86400000).toISOString() };
    await recordReview(owner, owner, a, input);
    expect((await opportunityEvidence(owner, a)).evidence[0]).toMatchObject({ ref: input.evidence, canQualify: true });
    expect(await opportunityEvidence(owner, b)).toMatchObject({ recommendation: "hold", evidence: [] });
    expect((await pipelineForecast(owner, secondPipeline)).queue[0]).toMatchObject({ reason: "No buyer evidence", eligible: false });
    await recordReview(owner, owner, a, { expectedRevision: 1, decision: "pending", fit: false });
    expect((await opportunityEvidence(owner, b)).evidence).toEqual([]);
    await expect(recordReview(owner, owner, b, input)).rejects.toMatchObject({ status: 409 });
    const own = await message("Can we book a demo?", 5000);
    expect((await opportunityEvidence(owner, b)).evidence.map(m => m.ref)).toEqual(["email:" + own.id]);
    expect((await pipelineForecast(owner, secondPipeline)).queue[0].reason).toBe("Buyer request needs review");
    await message("Stop", 500);
    for (const id of [a, b]) expect((await opportunityEvidence(owner, id)).recommendation).toBe("hold");
  });

  it("queues open deals atomically for the installed organization only", async () => {
    const orgId = randomUUID();
    const issuer = "https://issuer.example.test";
    await prisma.admetosWorkspace.create({ data: { workspaceId: owner, orgId, issuer } });
    vi.stubEnv("ADMETOS_EVENTS_URL", "https://events.example.test");
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    vi.stubEnv("ADMETOS_CLIENT_ID", "scalar");
    vi.stubEnv("ADMETOS_CLIENT_SECRET", "example");
    const events = () => prisma.admetosOutbox.findMany({ where: { orgId } });
    try {
      const input = { ...request, key: randomUUID(), name: "Private purchase" };
      const { entry } = await openOpportunity(owner, pipeline, input);
      await openOpportunity(owner, pipeline, input);
      expect(await events()).toHaveLength(1);
      expect(await importPurchases(owner, pipeline, [colleague, outsider, buyer])).toEqual({ count: 1 });
      expect(await importPurchases(owner, pipeline, [colleague])).toEqual({ count: 0 });
      await updatePipelineEntry(owner, pipeline, entry.id, { stage: "ENGAGING" });
      const rows = await events();
      expect(rows).toHaveLength(3);
      expect(rows.map(r => r.envelope)).toContainEqual(expect.objectContaining({
        type: "com.admetos.scalar.deal.updated", subject: "urn:admetos:scalar:deal:" + entry.id,
        data: expect.objectContaining({ object: expect.objectContaining({ is: "work", state: "active" }),
          links: [{ rel: "about", is: "person", urn: "urn:admetos:scalar:contact:" + buyer }] }),
      }));
      expect(JSON.stringify(rows)).not.toMatch(/Private purchase|Sample|amount|currency/);
      expect(JSON.stringify(rows)).not.toContain(outsider);
      await removePipelineEntry(owner, pipeline, entry.id);
      expect((await events()).map(e => e.envelope)).toContainEqual(expect.objectContaining({
        subject: "urn:admetos:scalar:deal:" + entry.id, type: "com.admetos.scalar.deal.deleted", data: {},
      }));
      await prisma.admetosWorkspace.update({ where: { workspaceId: owner }, data: { endedAt: new Date() } });
      await openOpportunity(owner, pipeline, { ...input, key: randomUUID() });
      expect(await events()).toHaveLength(4);
    } finally {
      vi.unstubAllEnvs();
      await prisma.admetosOutbox.deleteMany({ where: { orgId } });
    }
  });
});
