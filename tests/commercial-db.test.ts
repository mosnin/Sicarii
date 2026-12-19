import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { committeeHistory, openOpportunity, setCommittee } from "@/lib/opportunities";
import { recordReview } from "@/lib/opportunity-review";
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
    const forecast = await pipelineForecast(owner, pipeline);
    expect(forecast.queue).toHaveLength(2);
    expect(forecast.queue.filter(item => item.due)).toHaveLength(1);
    await expect(pipelineForecast(other, pipeline)).rejects.toMatchObject({ status: 404 });
  });
});
