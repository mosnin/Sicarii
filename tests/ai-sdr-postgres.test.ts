import { randomBytes, randomUUID } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { prisma } from "@/lib/prisma";
import { defaultAiSdrConfig, researchTerms, type AiSdrConfig } from "@/lib/ai-sdr";
import {
  createAiSdrConfig,
  updateAiSdrConfig,
  getAiSdrWorkspace,
  editAiSdrSetup,
  modelCapacity,
} from "@/lib/ai-sdr-store";
import { decide } from "@/lib/sales/plans/control";
import { readPlans } from "@/lib/sales/plans/read";
import { bounds } from "@/lib/sales/plans/spec";
import { configureResearch, fingerprint } from "@/lib/sales/research-ledger";
import { publish, revoke } from "@/lib/sales/knowledge";
import { emptyGuidance } from "@/lib/knowledge";
import { saveKnowledgeSnapshot } from "@/lib/knowledge-store";
const local =
  process.env.SCALAR_LOCAL_FIXTURE === "1" &&
  /^postgresql:\/\/scalar@127\.0\.0\.1:554\d\d\/scalar_test$/.test(process.env.POSTGRES_PRISMA_URL ?? "");
const uid = () => String(randomUUID());
const scope = (userId: string) => ({ userId, actor: "human:" + userId });
const issuer = "https://accounts.example.test";
const version = (r: { id: string; revision: number }) => ({ id: r.id, revision: r.revision });
describe.skipIf(!local)("AI SDR setup and approval on isolated PostgreSQL", () => {
  let admin: ReturnType<typeof scope>, other: ReturnType<typeof scope>, agent: ReturnType<typeof scope>;
  let config: AiSdrConfig, inbox: string, another: string, locked: string, foreign: string, evidence: string;
  const create = (q = config) => createAiSdrConfig(admin, { key: uid(), config: q });
  const proposed = async () => {
    const item = await create();
    const input = { action: "propose", key: uid(), ...version(item) };
    const result = await editAiSdrSetup(agent, input);
    const spec = researchTerms(config);
    const confirmation = {
      id: result.planId!,
      revision: 0,
      specHash: fingerprint(spec),
      confirmMicros: bounds(spec).lifetimeMicros,
    };
    return { input, result, confirmation };
  };
  beforeEach(async () => {
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    vi.stubEnv("ADMETOS_CLIENT_ID", "scalar");
    vi.stubEnv("ADMETOS_CLIENT_SECRET", uid());
    vi.stubEnv("RESEARCH_URL", "https://research.example.test");
    vi.stubEnv("SCALAR_RESEARCH_CACHE_KEY", randomBytes(32).toString("base64"));
    const ids = [uid(), uid()];
    [admin, other] = ids.map(scope);
    agent = { ...admin, actor: "mcp:admetos:agt_" + uid().replaceAll("-", "") };
    const { userId } = admin;
    await prisma.user.createMany({
      data: ids.map((id) => ({ id, clerkId: "sdr-" + id, email: id + "@example.test" })),
    });
    await prisma.admetosWorkspace.createMany({
      data: ids.map((workspaceId) => ({ workspaceId, issuer, orgId: "org_" + uid().replaceAll("-", "") })),
    });
    await prisma.teamMember.createMany({
      data: ids.map((id) => ({ workspaceId: id, userId: id, role: "admin" })),
    });
    [inbox, another, locked, foreign] = [uid(), uid(), uid(), uid()];
    await prisma.mailbox.createMany({
      data: [inbox, another, locked, foreign].map((id) => ({
        id,
        userId: id === foreign ? other.userId : userId,
        email: id + "@example.test",
        credentials: "NEVER_VISIBLE_IN_SDR",
        status: "ACTIVE",
        provider: id === locked ? ("AGENTMAIL" as const) : ("SMTP" as const),
        lastSyncedAt: new Date(),
        dailyCap: 20,
        warmupStartedAt: new Date(),
        warmupStartSends: 5,
        warmupDailyIncrease: 0,
      })),
    });
    await prisma.outreachSettings.create({
      data: { userId, postalAddress: "1 Sample Street", maxDailySends: 8 },
    });
    await configureResearch(admin, {
      revision: 0,
      dailyMicros: 65000,
      agentDailyMicros: 32000,
      maxCallMicros: 3000,
    });
    await saveKnowledgeSnapshot(admin, {
      action: "save",
      key: uid(),
      expectedRevision: 0,
      document: { ...emptyGuidance(), positioning: "Scheduling", buyer: "Regional managers" },
    });
    evidence = (
      await publish(admin, {
        url: "https://example.test/one",
        statement: "Includes a team calendar.",
        days: 7,
      })
    ).id!;
    config = {
      ...defaultAiSdrConfig(),
      industry: "Robotics",
      title: "Director",
      accounts: 2,
      people: 1,
      mailboxIds: [inbox],
      knowledgeRevision: 2,
      sourceIds: [evidence],
    };
  });
  afterEach(async () => {
    try {
      await prisma.user.deleteMany({ where: { id: { in: [admin.userId, other.userId] } } });
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("validates the workspace, membership and every referenced id, including retries", async () => {
    await expect(create({ ...config, mailboxIds: [foreign] })).rejects.toMatchObject({ status: 409 });
    await expect(create({ ...config, sourceIds: [uid()] })).rejects.toMatchObject({ status: 409 });
    await expect(createAiSdrConfig(agent, { key: uid(), config })).rejects.toMatchObject({ status: 403 });
    const input = { key: uid(), config };
    const saved = await createAiSdrConfig(admin, input);
    await expect(getAiSdrWorkspace(other, { id: saved.id })).rejects.toMatchObject({ status: 404 });
    await expect(modelCapacity(other, { setups: [version(saved)] })).rejects.toMatchObject({ status: 409 });
    const view = await getAiSdrWorkspace(admin, { id: saved.id });
    expect(JSON.stringify(view)).not.toContain(foreign);
    expect(JSON.stringify(view)).not.toContain("NEVER_VISIBLE_IN_SDR");
    expect(view.items[0].readiness).toMatchObject({ ready: true, room: 5, autonomousReady: false });
    expect(view.env.senders.find((b) => b.id === locked)).toMatchObject({
      room: 0,
      issue: "Requested replies only",
    });
    await prisma.teamMember.updateMany({ where: { userId: admin.userId }, data: { role: "member" } });
    await expect(createAiSdrConfig(admin, input)).rejects.toMatchObject({ status: 403 });
    await prisma.teamMember.deleteMany({ where: { userId: admin.userId } });
    await expect(getAiSdrWorkspace(admin)).rejects.toMatchObject({ status: 403 });
  });
  it("refreshes selected records outside the search page and drops deleted or revoked ones", async () => {
    const filters = {
      senderSearch: "no-text-matches",
      sourceSearch: "no-text-matches",
      previewSenders: [foreign, inbox],
      previewSources: [evidence],
    };
    const view = await getAiSdrWorkspace(admin, filters);
    expect(view.env.senders.map((b) => b.id)).toEqual([inbox]);
    expect(view.sources.map((s) => s.id)).toEqual([evidence]);
    expect(view).toMatchObject({ matchedSources: 0, matchedSenders: 0 });
    await prisma.mailbox.delete({ where: { id: inbox } });
    await revoke(admin, evidence);
    const next = await getAiSdrWorkspace(admin, filters);
    expect(next.sources).toEqual([]);
    expect(next.env.senders).toEqual([]);
    await expect(
      getAiSdrWorkspace(admin, { ...filters, previewSenders: [foreign, foreign] }),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("keeps a single receipt during concurrent saves and allows exactly one proposal", async () => {
    const input = { key: uid(), config };
    const created = await Promise.all(Array.from({ length: 6 }, () => createAiSdrConfig(admin, input)));
    expect(created.filter((r) => !r.replayed)).toHaveLength(1);
    const current = created[0];
    const edits = await Promise.allSettled(
      [1, 2, 3].map((n) =>
        updateAiSdrConfig(admin, {
          ...version(current),
          key: uid(),
          config: { ...config, dailySendLimit: n },
        }),
      ),
    );
    expect(edits.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const submit = { id: current.id, revision: 2, action: "propose", key: uid() };
    const linked = await Promise.all(Array.from({ length: 6 }, () => editAiSdrSetup(agent, submit)));
    expect(new Set(linked.map((r) => r.planId)).size).toBe(1);
    expect(linked.filter((r) => !r.replayed)).toHaveLength(1);
    const where = { userId: admin.userId };
    expect(await prisma.aiSdrRevision.count({ where })).toBe(3);
    expect(await prisma.salesResearchPlan.count({ where })).toBe(1);
    expect(await prisma.salesProject.count({ where })).toBe(0);
    expect(await prisma.salesResearchRequest.count({ where })).toBe(0);
    expect(await prisma.outboundEmail.count({ where })).toBe(0);
  });
  it("creates a real bounded plan only, then accepts separate human review without sending", async () => {
    const { input, result, confirmation } = await proposed();
    expect(await editAiSdrSetup(agent, input)).toMatchObject({ replayed: true, planId: result.planId });
    const view = await getAiSdrWorkspace(admin, { id: result.id });
    expect(view.items[0]).toMatchObject({ editable: false, plan: { id: result.planId, status: "draft" } });
    expect(view.history[0]).toMatchObject({
      action: "propose",
      review: { room: 5, senders: [{ id: inbox, cap: 5 }], sources: [{ id: evidence }] },
    });
    const p = await readPlans(admin, { id: result.planId });
    expect(p.items[0]).toMatchObject({ setup: version(result), spec: researchTerms(config) });
    await expect(
      editAiSdrSetup(admin, { action: "archive", key: uid(), ...version(result) }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(decide(agent, "approve", confirmation)).rejects.toMatchObject({ status: 403 });
    await expect(decide(admin, "approve", { ...confirmation, confirmMicros: 1 })).rejects.toMatchObject({
      status: 409,
    });
    const launch = await decide(admin, "approve", confirmation);
    expect(launch.status).toBe("active");
    expect(launch.projectId).toBeTruthy();
    expect(await prisma.outboundEmail.count({ where: { userId: admin.userId } })).toBe(0);
    await decide(agent, "pause", { id: launch.id, revision: launch.revision });
    await revoke(admin, evidence);
    await expect(decide(admin, "approve", { ...confirmation, revision: 2 })).rejects.toMatchObject({
      status: 409,
    });
    await decide(admin, "close", { id: launch.id, revision: 2 });
    const archived = await editAiSdrSetup(admin, { action: "archive", key: uid(), ...version(result) });
    expect((await getAiSdrWorkspace(admin)).items).toHaveLength(0);
    expect((await getAiSdrWorkspace(admin, { archived: true })).items[0].config.state).toBe("ARCHIVED");
    await editAiSdrSetup(admin, { action: "restore", key: uid(), ...version(archived) });
    expect((await getAiSdrWorkspace(admin)).items[0].readiness.canPropose).toBe(false);
  });
  it.each(["expired", "withdrawn", "inbox", "brief", "pin"])(
    "refuses stale %s between proposal and approval",
    async (kind) => {
      const { result, confirmation } = await proposed();
      if (kind === "expired")
        await prisma.salesSource.update({ where: { id: evidence }, data: { expiresAt: new Date(0) } });
      if (kind === "withdrawn") await revoke(admin, evidence);
      if (kind === "inbox") await prisma.mailbox.delete({ where: { id: inbox } });
      if (kind === "brief")
        await saveKnowledgeSnapshot(admin, {
          action: "save",
          key: uid(),
          expectedRevision: 2,
          document: emptyGuidance(),
        });
      if (kind === "pin")
        await prisma.aiSdrConfig.update({
          where: { id: result.id },
          data: { terms: { ...config, dailySendLimit: 1 } },
        });
      await expect(decide(admin, "approve", confirmation)).rejects.toMatchObject({ status: 409 });
      expect(await prisma.salesProject.count({ where: { userId: admin.userId } })).toBe(0);
      expect((await decide(admin, "close", { id: confirmation.id, revision: 0 })).status).toBe("closed");
    },
  );
  it("uses current workspace headroom and shares eligible warm senders without counting any twice", async () => {
    const one = await create(),
      two = await create({ ...config, name: "Other", mailboxIds: [inbox, another, locked] });
    const payload = { setups: [version(one), version(two)] };
    const result = await modelCapacity(admin, payload);
    expect(result).toMatchObject({ target: 10, allocated: 8, gap: 2, overlap: 2 });
    expect(result.rows.map((r) => r.allocated)).toEqual([4, 4]);
    await prisma.mailbox.update({ where: { id: another }, data: { lastSyncedAt: null } });
    expect(await modelCapacity(admin, payload)).toMatchObject({ allocated: 5 });
    await prisma.outreachSettings.update({ where: { userId: admin.userId }, data: { sendingPaused: true } });
    expect(await modelCapacity(admin, payload)).toMatchObject({ allocated: 0, paused: true });
    await updateAiSdrConfig(admin, { ...version(two), key: uid(), config });
    await expect(modelCapacity(admin, payload)).rejects.toMatchObject({ status: 409 });
  });
});
