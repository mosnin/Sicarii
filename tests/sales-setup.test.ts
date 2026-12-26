import { describe, it, expect, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { checkBus, workspaceSetup } from "@/lib/sales/setup";
import { CONSUMED_EVENT_TYPES } from "@/lib/admetos/intake";
import { secretAad, sealSecret } from "@/lib/admetos/bus";

const id = () => crypto.randomUUID();
const person = () => prisma.user.create({ data: { clerkId: id(), email: id() + "@private.invalid" } });
const key = Buffer.alloc(32, 13);
const issuer = "https://issuer.invalid";
const endpoint = "https://example.invalid/api/webhooks/admetos";
async function sample(run: (c: { userId: string; actorId: string }, orgId: string) => Promise<void>) {
  const account = await person();
  const admin = await person();
  const orgId = "org_" + id().replaceAll("-", "");
  const c = { userId: account.id, actorId: admin.id };
  try {
    for (const [name, value] of Object.entries({
      ADMETOS_ISSUER: issuer,
      ADMETOS_CLIENT_ID: "private-client",
      ADMETOS_CLIENT_SECRET: "private-secret",
      ADMETOS_EVENTS_URL: "https://events.invalid",
      ADMETOS_WEBHOOK_SECRET_KEY: key.toString("base64"),
      ADMETOS_EVENTS_WEBHOOK_URL: endpoint,
    }))
      vi.stubEnv(name, value);
    await prisma.admetosWorkspace.create({ data: { orgId, issuer, workspaceId: c.userId } });
    await prisma.teamMember.create({ data: { workspaceId: c.userId, userId: c.actorId, role: "admin" } });
    await run(c, orgId);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await prisma.admetosSubscription.deleteMany({ where: { orgId } });
    await prisma.admetosOutbox.deleteMany({ where: { orgId } });
    await prisma.admetosInboundEvent.deleteMany({ where: { orgId } });
    await prisma.agentCallLog.deleteMany({ where: { userId: { in: [account.id, admin.id] } } });
    await prisma.user.deleteMany({ where: { id: { in: [account.id, admin.id] } } });
  }
}
describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("setup with isolated PostgreSQL", () => {
  it("refuses other people, members, a different issuer and a withdrawn organization before any requests", () =>
    sample(async (c) => {
      const f = vi.fn();
      vi.stubGlobal("fetch", f);
      expect((await workspaceSetup(c)).signals).toMatchObject({
        gateway: false,
        agentAccess: true,
        wallet: "local",
        research: false,
        sync: false,
      });
      await expect(workspaceSetup({ ...c, actorId: id() })).rejects.toMatchObject({ status: 403 });
      const team = { workspaceId: c.userId, userId: c.actorId };
      const change = (role: string) =>
        prisma.teamMember.update({ where: { workspaceId_userId: team }, data: { role } });
      await change("member");
      await expect(workspaceSetup(c)).rejects.toMatchObject({ status: 403 });
      await expect(checkBus(c)).rejects.toMatchObject({ status: 403 });
      await change("admin");
      vi.stubEnv("ADMETOS_ISSUER", "https://else.invalid");
      await expect(workspaceSetup(c)).rejects.toMatchObject({ status: 403 });
      vi.stubEnv("ADMETOS_ISSUER", issuer);
      await prisma.admetosWorkspace.update({
        where: { workspaceId: c.userId },
        data: { endedAt: new Date() },
      });
      await expect(workspaceSetup(c)).rejects.toMatchObject({ status: 403 });
      expect(f).not.toHaveBeenCalled();
    }));
  it("separates local keys from the current remote status and checks access again after the network", () =>
    sample(async (c, orgId) => {
      const filter = CONSUMED_EVENT_TYPES[0];
      const subId = "sub_" + id();
      await prisma.admetosSubscription.create({
        data: {
          orgId,
          subscriptionId: subId,
          filter,
          endpoint,
          sealedSecret: sealSecret(key, "private-value", secretAad(orgId, subId)),
        },
      });
      expect((await workspaceSetup(c)).local).toMatchObject({ readable: 1, extra: 0 });
      let withdraw = false;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;
        if (path === "/oauth2/token")
          return Response.json({ access_token: "private-token", expires_in: 3600 });
        if (withdraw) await prisma.teamMember.deleteMany({ where: { workspaceId: c.userId } });
        return Response.json({ subscriptions: [{ id: subId, filter, endpoint, status: "paused" }] });
      });
      const active = await checkBus(c);
      expect(active).toMatchObject({ paused: 1, active: 0, held: null });
      expect(JSON.stringify(active)).not.toContain("private");
      vi.stubEnv("ADMETOS_WEBHOOK_SECRET_KEY", Buffer.alloc(32, 14).toString("base64"));
      expect((await workspaceSetup(c)).local).toMatchObject({ readable: 0, extra: 1 });
      withdraw = true;
      await expect(checkBus(c)).rejects.toMatchObject({ status: 403 });
    }));
  it("does not infer transactions from settings, failed or stale calls, other workspaces or a manual adjustment", () =>
    sample(async (c, orgId) => {
      const { userId } = c;
      const now = new Date();
      const yesterday = new Date(+now - 86_401_000);
      const f = vi.fn();
      vi.stubGlobal("fetch", f);
      const call = {
        userId,
        actorId: "admetos:agt_private_test",
        actorLabel: "private",
        surface: "mcp",
        allowed: true,
        tool: "sales_claim",
        outcome: "succeeded",
      };
      await prisma.agentCallLog.createMany({
        data: [
          { ...call, createdAt: yesterday },
          { ...call, actorId: "personal_private" },
          { ...call, outcome: "failed" },
          { ...call, userId: c.actorId },
          { ...call, allowed: false },
          { ...call, surface: "internal", tool: "internal_agent" },
        ],
      });
      await prisma.salesResearchPolicy.create({ data: { userId, agentDailyMicros: 3000 } });
      const research = {
        userId,
        orgId,
        fingerprint: id(),
        actorHash: id(),
        delegated: true,
        operation: "treg.people.search",
        policyVersion: 0,
        ceilingMicros: 100,
        costMicros: 90,
        state: "settled",
        receiptId: "rsr_private_123",
      };
      await prisma.salesResearchRequest.createMany({
        data: [
          { ...research, keyHash: id(), reason: "operator_reconciled" },
          { ...research, keyHash: id(), receiptId: "rsr_private_else", orgId: id() },
          { ...research, keyHash: id(), receiptId: null },
          { ...research, keyHash: id(), receiptId: "rsr_private_over", costMicros: 101 },
          { ...research, keyHash: id(), receiptId: "rsr_private_fake", operation: "treg.wrong" },
          { ...research, keyHash: id(), receiptId: null, state: "uncertain" },
        ],
      });
      const meter = {
        userId,
        issuer,
        orgId,
        state: "paid",
        units: 1,
        price: 1,
        ceiling: 1,
        action: "research",
        surface: "mcp",
        expiresAt: now,
      };
      await prisma.salesMeter.createMany({
        data: [
          { ...meter, holdId: "hld_bad", ledgerId: "led_bad" },
          { ...meter, state: "review" },
          {
            ...meter,
            issuer: "https://other.invalid",
            holdId: "hld_" + "a".repeat(24),
            ledgerId: "led_" + "b".repeat(24),
          },
        ],
      });
      await prisma.outreachSettings.create({ data: { userId, agentMayBuy: false, sendingPaused: true } });
      await prisma.mailbox.create({
        data: {
          userId,
          email: "private@example.invalid",
          provider: "SMTP",
          credentials: "private",
          readFailures: 1,
          lastSyncedAt: now,
        },
      });
      const setup = await workspaceSetup(c);
      expect(setup.signals).toMatchObject({
        paused: true,
        mayBuy: false,
        mail: true,
        mailFailure: true,
        sync: false,
        gateway: false,
        assistant: false,
        allowance: true,
        research: false,
        researchReview: true,
        captured: false,
        manual: true,
      });
      await prisma.salesResearchRequest.create({
        data: { ...research, keyHash: id(), receiptId: "rsr_private_456" },
      });
      await prisma.salesMeter.create({
        data: { ...meter, holdId: "hld_" + "c".repeat(24), ledgerId: "led_" + "d".repeat(24) },
      });
      await prisma.agentCallLog.createMany({ data: [call, { ...call, surface: "internal" }] });
      await prisma.mailbox.updateMany({ where: { userId }, data: { readFailures: 0 } });
      await prisma.admetosInboundEvent.create({
        data: { orgId, type: CONSUMED_EVENT_TYPES[0], eventId: id() },
      });
      await prisma.admetosOutbox.createMany({
        data: [
          { id: id(), orgId, envelope: {}, publishedAt: now },
          { id: id(), orgId, envelope: {}, createdAt: yesterday },
          { id: id(), orgId, envelope: {}, droppedAt: now },
        ],
      });
      const done = await workspaceSetup(c);
      expect(done.signals).toMatchObject({
        research: true,
        delegated: true,
        captured: true,
        gateway: true,
        assistant: true,
        incoming: true,
        outgoing: true,
        overdue: true,
        dropped: true,
        sync: true,
        mailFailure: false,
      });
      expect(JSON.stringify(done)).not.toMatch(/private|hld_|led_|agt_|rsr_/);
      for (const value of [orgId, userId, c.actorId]) expect(JSON.stringify(done)).not.toContain(value);
      expect(f).not.toHaveBeenCalled();
    }));
});
