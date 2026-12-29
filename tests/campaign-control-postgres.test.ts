import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { writeEmailForContact } from "@/lib/outreach/writer";

const model = vi.hoisted(() => vi.fn());
vi.mock("ai", () => ({ generateObject: model }));
import {
  campaignHistory,
  changeCampaign,
  createCampaign,
  enrollContacts,
  retryWrites,
  setCampaignStatus,
  unenrollContact,
} from "@/lib/outreach/campaign-operations";
import { reviewCampaignGrounding } from "@/lib/outreach/campaign-grounding";

const issuer = "https://accounts.example.test";
const user = () => ({ clerkId: randomUUID(), email: randomUUID() + "@fixture.test" });
let userId: string, actorId: string, campaignId: string;
const who = () => ({ userId, actor: "human:" + actorId });
const agent = () => ({ userId, actor: "mcp:admetos:agt_123456789" });
const current = () => prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
async function buyers(n: number) {
  const ids = Array.from({ length: n }, () => randomUUID());
  await prisma.contact.createMany({
    data: ids.map((id, i) => ({
      id,
      userId,
      email: id + (i % 2 ? "@Factory.test" : "@factory.test"),
      emailStatus: "verified",
    })),
  });
  return ids;
}
async function draft(
  contactId: string,
  status: "APPROVED" | "SENDING" | "PENDING_APPROVAL",
  sentAt: Date | null = null,
) {
  return prisma.outboundEmail.create({
    data: {
      userId,
      campaignId,
      contactId,
      kind: "COLD",
      status,
      sentAt,
      toAddr: contactId + "@factory.test",
      subject: "Scheduling",
      body: "Could we talk?",
      approvedBy: actorId,
      approvalStamp: "fixture",
      approvedAt: new Date(),
    },
  });
}
describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("campaign authority and concurrent changes", () => {
  beforeEach(async () => {
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    userId = (await prisma.user.create({ data: user() })).id;
    actorId = (await prisma.user.create({ data: user() })).id;
    await prisma.admetosWorkspace.create({
      data: { issuer, workspaceId: userId, orgId: "org_" + randomUUID().replaceAll("-", "") },
    });
    await prisma.teamMember.create({ data: { userId: actorId, workspaceId: userId, role: "member" } });
    await prisma.outreachSettings.create({ data: { userId, agentAccessEnabled: true } });
    campaignId = (await createCampaign(who(), { name: "Buyer pilot", brief: "First version" })).id;
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: [userId, actorId] } } });
  });
  const generated = {
    object: {
      tip: "a pilot",
      whyPicked: "Planning a pilot",
      subject: "a pilot",
      body: "Your team is planning a pilot. Worth a look?",
    },
  };
  const writing = async () => {
    vi.stubEnv("OPENAI_API_KEY", "unused-local-writer");
    await prisma.outreachSettings.update({
      where: { userId },
      data: { requireTip: false, humanizer: false },
    });
    const [contactId] = await buyers(1);
    model.mockReset().mockResolvedValue(generated);
    return { contactId, run: () => writeEmailForContact(userId, contactId, { caller: agent() }) };
  };
  it("creates and charges a one-off draft once across 24 writers and opens a distinct attempt after closure", async () => {
    const { contactId, run } = await writing();
    const results = await Promise.allSettled(Array.from({ length: 24 }, run));
    const complete = results.flatMap((r) =>
      r.status === "fulfilled" && "id" in r.value ? [r.value.id] : [],
    );
    expect(complete.length).toBeGreaterThan(0);
    expect(new Set(complete).size).toBe(1);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ status: 409 });
    expect(model).toHaveBeenCalledTimes(1);
    expect(await prisma.salesMeter.count({ where: { userId, state: "paid", action: "email_draft" } })).toBe(
      1,
    );
    expect(await run()).toMatchObject({ id: complete[0], alreadyExisted: true });
    const id = complete[0]!;
    for (const status of ["HELD", "APPROVED", "SENDING", "MAYBE_SENT"] as const) {
      await prisma.outboundEmail.update({ where: { id }, data: { status } });
      await expect(run()).rejects.toMatchObject({ status: 409 });
    }
    expect(model).toHaveBeenCalledTimes(1);
    await prisma.outboundEmail.update({ where: { id }, data: { status: "CANCELLED" } });
    expect(await run()).not.toMatchObject({ id });
    expect(model).toHaveBeenCalledTimes(2);
    expect(await prisma.outboundEmail.count({ where: { userId, contactId } })).toBe(2);
    expect(await prisma.salesMeter.count({ where: { userId, state: "paid", action: "email_draft" } })).toBe(
      2,
    );
  });
  it("releases a failed attempt and stops before and after composition on changes to contact permission", async () => {
    const { contactId, run } = await writing();
    model.mockRejectedValueOnce(new Error("local provider unavailable"));
    await expect(run()).rejects.toThrow("local provider unavailable");
    model.mockImplementationOnce(async () => {
      await prisma.contactSocialMessage.create({
        data: { contactId, direction: "INBOUND", channel: "LINKEDIN", body: "Please unsubscribe me." },
      });
      return generated;
    });
    await expect(run()).rejects.toMatchObject({ status: 409 });
    await expect(run()).rejects.toMatchObject({ status: 409 });
    expect(model).toHaveBeenCalledTimes(2);
    expect(await prisma.outboundEmail.count({ where: { userId, contactId } })).toBe(0);
    expect(
      await prisma.salesMeter.count({ where: { userId, state: "released", action: "email_draft" } }),
    ).toBe(2);
    expect(await prisma.salesMeter.count({ where: { userId, state: "paid" } })).toBe(0);
    await enrollContacts(who(), campaignId, { contactIds: [contactId] });
    expect(await writeEmailForContact(userId, contactId, { caller: who(), campaignId })).toMatchObject({
      status: "stopped",
      reason: "permission",
    });
    expect(model).toHaveBeenCalledTimes(2);
  });
  it("does not keep a draft when a campaign edit or a revoked delegate overtakes a writing job", async () => {
    const { contactId, run } = await writing();
    await enrollContacts(who(), campaignId, { contactIds: [contactId] });
    model.mockImplementationOnce(async () => {
      await changeCampaign(who(), campaignId, { expectedRevision: 1, brief: "New offer" });
      return generated;
    });
    expect(await writeEmailForContact(userId, contactId, { caller: who(), campaignId })).toMatchObject({
      status: "blocked",
      reason: "enrollment_changed",
    });
    model.mockImplementationOnce(async () => {
      await prisma.outreachSettings.update({ where: { userId }, data: { agentAccessEnabled: false } });
      return generated;
    });
    await expect(run()).rejects.toMatchObject({ status: 403 });
    expect(await prisma.outboundEmail.count({ where: { userId, contactId } })).toBe(0);
    expect(await prisma.salesMeter.count({ where: { userId, state: "released" } })).toBe(2);
    expect(await prisma.salesMeter.count({ where: { userId, state: "paid" } })).toBe(0);
  });
  it("admits two people from one company across 24 simultaneous requests", async () => {
    const ids = await buyers(24);
    const responses = await Promise.all(
      ids.map((id) => enrollContacts(agent(), campaignId, { contactIds: [id] })),
    );
    expect(responses.reduce((n, r) => n + r.enrolled, 0)).toBe(2);
    const skips = responses.flatMap((r) => r.skipped);
    expect(skips).toHaveLength(22);
    expect(skips.every((r) => r.reason === "company_cap")).toBe(true);
    expect(await prisma.campaignEnrollment.count({ where: { userId, campaignId, status: "ACTIVE" } })).toBe(
      2,
    );
    const a = await prisma.campaignEnrollment.findFirstOrThrow({ where: { userId, campaignId } });
    await unenrollContact(who(), campaignId, a.contactId);
    expect(
      await enrollContacts(who(), campaignId, { contactIds: [skips[2].contactId, skips[1].contactId] }),
    ).toEqual({
      enrolled: 1,
      skipped: [{ contactId: skips[1].contactId, reason: "company_cap" }],
    });
  });
  it("does not let a retry bypass a suppression, eligibility or another member's new enrollment", async () => {
    const ids = await buyers(8);
    const [stopped, blocked, active, extra, bad, eligible, manual, foreign] = ids;
    await prisma.contact.update({
      where: { id: bad },
      data: { email: "bad@other.test", emailStatus: "invalid" },
    });
    await prisma.contact.update({ where: { id: eligible }, data: { email: "eligible@other.test" } });
    await prisma.contact.update({ where: { id: blocked }, data: { email: "blocked@work.test" } });
    await prisma.suppression.create({
      data: { userId, kind: "DOMAIN", value: "work.test", reason: "opt_out" },
    });
    await prisma.suppression.create({
      data: { userId, kind: "EMAIL", value: stopped + "@factory.test", reason: "manual" },
    });
    await prisma.campaignEnrollment.createMany({
      data: [stopped, blocked, bad, eligible, manual, foreign].map((contactId) => ({
        userId,
        campaignId,
        contactId,
        status: "STOPPED" as const,
        writeAttempts: 3,
        stopReason: contactId === manual ? "manual" : contactId === foreign ? "write_failed" : "no_tip",
      })),
    });
    await enrollContacts(who(), campaignId, { contactIds: [active, extra] });
    const retries = await Promise.all(
      Array.from({ length: 6 }, () => retryWrites(who(), { campaignId, reason: "no_tip" })),
    );
    expect(retries.reduce((n, r) => n + r.requeued, 0)).toBe(1);
    expect(retries.every((r) => r.skipped === 3 && r.remaining === 0)).toBe(true);
    expect(await retryWrites(who(), { reason: "write_failed" })).toEqual({
      requeued: 0,
      skipped: 1,
      remaining: 0,
    });
    await unenrollContact(who(), campaignId, extra);
    expect(await retryWrites(who(), { reason: "write_failed" })).toEqual({
      requeued: 1,
      skipped: 0,
      remaining: 0,
    });
    const rows = await prisma.campaignEnrollment.findMany({ where: { campaignId, status: "ACTIVE" } });
    expect(rows.map((row) => row.contactId).sort()).toEqual([active, eligible, foreign].sort());
    expect(rows.every((row) => row.writeAttempts === 0 && !row.stopReason)).toBe(true);
    await prisma.suppression.deleteMany({ where: { userId } });
  });
  it("retries in bounded deterministic waves and fills the last available company slot once", async () => {
    const count = 507;
    const ids = await buyers(count);
    await prisma.$executeRaw`UPDATE contacts SET email='lead@'||id||'.example.test' WHERE "userId"=${userId}`;
    await prisma.campaignEnrollment.createMany({
      data: ids.map((contactId) => ({
        userId,
        campaignId,
        contactId,
        status: "STOPPED" as const,
        writeAttempts: 3,
        stopReason: "write_failed",
      })),
    });
    const retry = () => retryWrites(who(), { campaignId, reason: "write_failed" });
    expect(await retry()).toEqual({ requeued: 500, skipped: 0, remaining: 7 });
    expect(await retry()).toEqual({ requeued: 7, skipped: 0, remaining: 0 });
    await prisma.$executeRaw`UPDATE contacts SET email=id||'@company.example.test' WHERE "userId"=${userId}`;
    await prisma.campaignEnrollment.updateMany({
      where: { userId, contactId: { not: ids[0] } },
      data: { status: "STOPPED", stopReason: "write_failed" },
    });
    expect(await retry()).toEqual({ requeued: 1, skipped: 505, remaining: 0 });
    expect(await retry()).toEqual({ requeued: 0, skipped: 505, remaining: 0 });
  });
  it("does not commit the edit if the status is invalid and admits only one competing edit", async () => {
    await expect(
      changeCampaign(who(), campaignId, { expectedRevision: 1, name: "Bad edit", status: "PAUSED" }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(changeCampaign(who(), campaignId, { name: "Bad edit" })).rejects.toMatchObject({
      status: 428,
    });
    expect(await current()).toMatchObject({ name: "Buyer pilot", revision: 1, status: "DRAFT" });
    const responses = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        changeCampaign(who(), campaignId, {
          expectedRevision: 1,
          name: "Pilot " + i,
          brief: "New offer " + i,
          status: "ACTIVE",
        }),
      ),
    );
    expect(responses.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(responses.filter((x) => x.status === "rejected" && x.reason.status === 409)).toHaveLength(11);
    const row = await current();
    expect(row.revision).toBe(2);
    expect(row.name.slice(6)).toEqual(row.brief!.split(" ").at(-1));
    expect(await campaignHistory(userId, campaignId, actorId)).toMatchObject([
      { revision: 2, previous: "DRAFT", status: "ACTIVE", by: "You" },
      { revision: 1, fields: ["created"] },
    ]);
    await expect(reviewCampaignGrounding(who(), { campaignId, expectedRevision: 1 })).rejects.toMatchObject({
      status: 409,
    });
    await setCampaignStatus(agent(), campaignId, "PAUSED");
    await setCampaignStatus(agent(), campaignId, "PAUSED");
    expect((await current()).revision).toBe(3);
    await expect(setCampaignStatus(agent(), campaignId, "ACTIVE", 3)).rejects.toMatchObject({ status: 403 });
    await expect(
      changeCampaign(agent(), campaignId, { status: "PAUSED", brief: "Changed" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      changeCampaign(who(), campaignId, { status: "ACTIVE", expectedRevision: 2 }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("holds reversible mail on a changed brief and archives without cancelling any reserved message", async () => {
    const [a, b] = await buyers(2);
    await enrollContacts(who(), campaignId, { contactIds: [a, b] });
    const first = await draft(a, "APPROVED"),
      pending = await draft(b, "SENDING"),
      reserved = await draft(b, "SENDING", new Date());
    await changeCampaign(who(), campaignId, { expectedRevision: 1, brief: "Updated" });
    expect(
      await prisma.outboundEmail.count({
        where: { campaignId, status: "HELD", reviewRevision: 1, approvalStamp: null },
      }),
    ).toBe(2);
    await setCampaignStatus(who(), campaignId, "ARCHIVED", 2);
    const log = await campaignHistory(userId, campaignId, actorId);
    expect(log[0]).toMatchObject({ status: "ARCHIVED", cancelled: 2, stopped: 2 });
    expect(log[1]).toMatchObject({ held: 2, fields: ["brief"] });
    expect(JSON.stringify(log)).not.toContain("Updated");
    expect(
      await prisma.outboundEmail.count({
        where: { id: { in: [first.id, pending.id] }, status: "CANCELLED" },
      }),
    ).toBe(2);
    expect((await prisma.outboundEmail.findUniqueOrThrow({ where: { id: reserved.id } })).status).toBe(
      "SENDING",
    );
    await expect(retryWrites(who(), { campaignId, reason: "no_tip" })).rejects.toMatchObject({ status: 409 });
    await expect(enrollContacts(who(), campaignId, { contactIds: [a] })).rejects.toMatchObject({
      status: 409,
    });
    expect(await prisma.campaignEnrollment.count({ where: { campaignId, status: "ACTIVE" } })).toBe(0);
  });
  it("requires a live membership and excludes project keys from workspace decisions", async () => {
    const project = await prisma.apiKey.create({
      data: {
        userId,
        name: "Project",
        prefix: "test",
        last4: "test",
        hashedKey: randomUUID(),
        accessProfile: "worker",
        projectId: randomUUID(),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const worker = { userId, actor: "mcp:" + project.id };
    await expect(reviewCampaignGrounding(worker, { campaignId })).rejects.toMatchObject({ status: 403 });
    await expect(enrollContacts(worker, campaignId, { contactIds: [randomUUID()] })).rejects.toMatchObject({
      status: 403,
    });
    await prisma.teamMember.deleteMany({ where: { workspaceId: userId } });
    await expect(setCampaignStatus(who(), campaignId, "ACTIVE", 1)).rejects.toMatchObject({ status: 403 });
    await prisma.outreachSettings.update({ where: { userId }, data: { agentAccessEnabled: false } });
    await expect(createCampaign(agent(), { name: "Another" })).rejects.toMatchObject({ status: 403 });
    expect(await current()).toMatchObject({ status: "DRAFT", revision: 1 });
  });
});
