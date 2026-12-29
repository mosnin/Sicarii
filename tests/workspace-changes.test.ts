import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { getAgentAccess, setAgentAccess } from "@/lib/channels/agent-access";
import { changeWorkspaceSettings } from "@/lib/outreach/settings";
import { lockMembership } from "@/lib/sales/authority";
import { generateApiKey } from "@/lib/api-auth";
import { resolveRequestUser, type AuthContext } from "@/lib/auth-utils";

async function isolated(run: (ctx: AuthContext) => Promise<void>) {
  const id = crypto.randomUUID();
  const account = await prisma.user.create({
    data: { clerkId: "workspace-" + id, email: id + "@workspace.invalid", accountType: "workspace" },
  });
  const actor = await prisma.user.create({ data: { clerkId: "actor-" + id, email: id + "@actor.invalid" } });
  try {
    await prisma.admetosWorkspace.create({
      data: { issuer: "https://issuer.invalid", orgId: crypto.randomUUID(), workspaceId: account.id },
    });
    await prisma.teamMember.create({ data: { workspaceId: account.id, userId: actor.id, role: "admin" } });
    await run({ account, actor, workspaceRole: "admin" });
  } finally {
    await prisma.agentCallLog.deleteMany({ where: { userId: { in: [account.id, actor.id] } } });
    await prisma.user.deleteMany({ where: { id: { in: [account.id, actor.id] } } });
  }
}

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("Admetos workspace controls", () => {
  it("validates sparse schedule updates against the committed window and rolls back other fields", () =>
    isolated(async (ctx) => {
      await changeWorkspaceSettings(ctx, { sendWindowStart: 9, sendWindowEnd: 17, agentAccessEnabled: true });
      await expect(
        changeWorkspaceSettings(ctx, { sendWindowEnd: 9, agentAccessEnabled: false }),
      ).rejects.toMatchObject({ status: 400 });
      const saved = await prisma.outreachSettings.findUniqueOrThrow({ where: { userId: ctx.account.id } });
      expect(saved).toMatchObject({ sendWindowStart: 9, sendWindowEnd: 17, agentAccessEnabled: true });
      const results = await Promise.allSettled([
        changeWorkspaceSettings(ctx, { sendWindowStart: 15 }),
        changeWorkspaceSettings(ctx, { sendWindowEnd: 12 }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const effective = await prisma.outreachSettings.findUniqueOrThrow({
        where: { userId: ctx.account.id },
      });
      expect(effective.sendWindowEnd).toBeGreaterThan(effective.sendWindowStart);
    }));

  it("holds the same billing gate for the x402 endpoints as for MCP, with no payment challenge", () =>
    isolated(async (ctx) => {
      const { plaintext, ...stored } = generateApiKey();
      const key = await prisma.apiKey.create({
        data: { ...stored, userId: ctx.account.id, name: "Fixture", createdById: ctx.actor.id },
      });
      const allowed = async () =>
        Boolean(
          await resolveRequestUser(
            new Request("https://scalar.invalid/api/x402/topup", {
              method: "POST",
              headers: { authorization: "Bearer " + plaintext },
            }),
          ),
        );
      await setAgentAccess(ctx, { enabled: true, mayBuy: true });
      expect(await allowed()).toBe(true);
      await setAgentAccess(ctx, { mayBuy: false });
      expect(await allowed()).toBe(false);
      await setAgentAccess(ctx, { enabled: false, mayBuy: true });
      expect(await allowed()).toBe(false);
      await setAgentAccess(ctx, { enabled: true });
      expect(await allowed()).toBe(true);
      await prisma.admetosWorkspace.update({
        where: { workspaceId: ctx.account.id },
        data: { endedAt: new Date() },
      });
      expect(await allowed()).toBe(false);
      await prisma.admetosWorkspace.update({
        where: { workspaceId: ctx.account.id },
        data: { endedAt: null },
      });
      await prisma.apiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
      expect(await allowed()).toBe(false);
    }));

  it("refuses a queued admin change when membership changes before the write", () =>
    isolated(async (ctx) => {
      await setAgentAccess(ctx, { enabled: false, mayBuy: false });
      let pending: Promise<unknown> | undefined;
      await prisma.$transaction(async (tx) => {
        await lockMembership(tx, ctx.account.id);
        pending = expect(setAgentAccess(ctx, { enabled: true, mayBuy: true })).rejects.toMatchObject({
          status: 403,
        });
        await tx.teamMember.update({
          where: { workspaceId_userId: { workspaceId: ctx.account.id, userId: ctx.actor.id } },
          data: { role: "member" },
        });
      });
      await pending;
      expect(await getAgentAccess(ctx.account.id)).toMatchObject({ enabled: false, mayBuy: false });
      await expect(
        setAgentAccess({ ...ctx, workspaceRole: "member" }, { enabled: true }),
      ).rejects.toMatchObject({ status: 403 });
    }));

  it("reads every equal-time call exactly once, even when newer rows arrive", () =>
    isolated(async (ctx) => {
      const at = new Date("2026-01-01T00:00:00.000Z");
      const userId = ctx.account.id;
      await prisma.agentCallLog.createMany({
        data: Array.from({ length: 81 }, (_, i) => ({
          createdAt: at,
          userId,
          tool: "read_" + i,
          allowed: i % 2 === 0,
        })),
      });
      await prisma.agentCallLog.create({
        data: { createdAt: at, userId: ctx.actor.id, tool: "other", allowed: false },
      });
      const first = await getAgentAccess(userId, { limit: 7 });
      const ids = new Set(first.calls.map((c) => c.id));
      expect(first.refusedCount).toBe(40);
      expect(first.totalCount).toBe(81);
      await prisma.agentCallLog.create({
        data: { createdAt: new Date(at.getTime() + 10), userId, tool: "newer", allowed: true },
      });
      let before = first.nextBefore;
      for (let n = 0; n < 13 && before; n++) {
        const next = await getAgentAccess(userId, { limit: 7, before });
        for (const c of next.calls) {
          expect(c.tool.startsWith("read_")).toBe(true);
          expect(ids.has(c.id)).toBe(false);
          ids.add(c.id);
        }
        before = next.nextBefore;
      }
      expect(before).toBeNull();
      expect(ids.size).toBe(81);
      expect((await getAgentAccess(userId, { before: at.toISOString() })).calls).toHaveLength(0);
      await expect(getAgentAccess(userId, { before: "bad~cursor" })).rejects.toMatchObject({ status: 400 });
    }));
});
