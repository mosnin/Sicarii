import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, it, expect, describe, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { addCredits, getBilling, withCredits } from "@/lib/credits";
import { claimSlot } from "@/lib/schedule-ticks";
import { storeScheduledResults } from "@/lib/scheduled-research";
import { sweepMeters } from "@/lib/wallet/meter";
import { backgroundWork, measureSpend, track } from "@/lib/wallet/context";
import {
  proposeAutopilotPlan,
  approveAutopilotPlan,
  runAutopilotStep,
  claimAutopilotTick,
  pauseAutopilotPlan,
} from "@/lib/autopilot-operations";

export const issuer = "https://accounts.test";
const id = () => randomUUID().replaceAll("-", "");
const tomorrow = () => new Date(Date.now() + 86400000);

it("reserves synchronous headroom across parallel nested provider calls", async () => {
  let confirmed = 0;
  await measureSpend(
    "u",
    12,
    async () => {
      const release = track("u", 9);
      expect(() => track("u", 4)).toThrow(/allocation/);
      expect(() => track("v", 1)).toThrow(/allocation/);
      release(3);
      release(0);
      track("u", 9)(5);
    },
    (units) => {
      confirmed = units;
    },
  );
  expect(confirmed).toBe(8);
});

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "workspace and autonomous spending in PostgreSQL",
  () => {
    let userId: string;
    const balance = () => getBilling(userId);
    const set = (creditsRemaining: number) =>
      prisma.user.update({ where: { id: userId }, data: { creditsRemaining } });
    const item = (key: string, run = async () => {}) =>
      withCredits(
        userId,
        "find_companies",
        async (pay) => {
          await run();
          await pay({ ref: "local-only" });
        },
        { requestKey: key },
      );
    beforeEach(async () => {
      vi.stubEnv("ADMETOS_ISSUER", issuer);
      userId = (
        await prisma.user.create({
          data: {
            clerkId: id(),
            email: id() + "@example.test",
            creditsRemaining: 120,
            creditsResetAt: tomorrow(),
            plan: "free",
          },
        })
      ).id;
      await prisma.admetosWorkspace.create({ data: { workspaceId: userId, issuer, orgId: "org_" + id() } });
      await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
    });
    it("admits only one copy of a scheduled draft and permits another attempt after an exact release", async () => {
      let runs = 0;
      const draft = (succeed: boolean) =>
        backgroundWork(
          "campaigns",
          () =>
            withCredits(
              userId,
              "email_draft",
              async (pay) => {
                runs++;
                if (succeed) await pay();
              },
              { requestKey: "enrollment:the-same-person:0" },
            ),
          userId,
        );
      await draft(false);
      const outcomes = await Promise.allSettled(Array.from({ length: 24 }, () => draft(true)));
      expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
      expect(runs).toBe(2);
      await expect(draft(true)).rejects.toMatchObject({ status: 409 });
      expect(await prisma.salesMeter.count({ where: { userId, state: "paid" } })).toBe(1);
      expect(await prisma.salesMeter.count({ where: { userId, state: "released" } })).toBe(1);
    });
    it.each(["research", "monitor"] as const)(
      "fences 16 %s replicas, stale configuration and missed slots",
      async (kind) => {
        const now = new Date("2026-12-26T14:11:00Z");
        const data = {
          userId,
          name: "Scheduled",
          query: "query",
          frequency: "hourly",
          nextRunAt: new Date("2026-12-24T11:04:00Z"),
        };
        const row =
          kind === "research"
            ? await prisma.researchSchedule.create({ data })
            : await prisma.intentMonitor.create({ data });
        const winners = (
          await Promise.all(Array.from({ length: 16 }, () => claimSlot(kind, row, now)))
        ).filter(Boolean);
        expect(winners).toHaveLength(1);
        expect(winners[0]?.next.toISOString()).toBe("2026-12-26T15:04:00.000Z");
        const read = () =>
          kind === "research"
            ? prisma.researchSchedule.findUniqueOrThrow({ where: { id: row.id } })
            : prisma.intentMonitor.findUniqueOrThrow({ where: { id: row.id } });
        const slot = await read();
        expect(slot.lastRunAt).toBeNull();
        await winners[0]!.completed();
        expect((await read()).lastRunAt).toEqual(now);
        const modified = await read();
        const change = {
          where: { id: row.id },
          data: { query: "another", updatedAt: new Date(+modified.updatedAt + 1000) },
        };
        if (kind === "research") await prisma.researchSchedule.update(change);
        else await prisma.intentMonitor.update(change);
        await expect(claimSlot(kind, modified, tomorrow())).resolves.toBeNull();
      },
    );
    it("appends simultaneous findings while preserving the sales stage, ownership and archival decision", async () => {
      const { id } = await prisma.contact.create({
        data: { userId, name: "Fixture", status: "WON", notes: "Meeting agreed" },
      });
      const target = { userId, targetId: id, targetType: "contact" };
      const apply = (answer: string) => storeScheduledResults(target, { answer, sources: [] }, new Date());
      const read = () => prisma.contact.findUniqueOrThrow({ where: { id } });
      expect(await apply("   ")).toEqual([]);
      const parallel = await Promise.all(["Finding one", "Finding two"].map(apply));
      expect(parallel.map((a) => a.length)).toEqual([1, 1]);
      const result = await read();
      expect(result.status).toBe("WON");
      for (const words of ["Meeting agreed", "Finding one", "Finding two"])
        expect(result.notes).toContain(words);
      expect(
        await storeScheduledResults(
          { ...target, userId: "other" },
          { answer: "Unrelated", sources: [] },
          new Date(),
        ),
      ).toEqual([]);
      await prisma.contact.update({ where: { id }, data: { status: "ARCHIVED" } });
      expect(await apply("Unrelated")).toEqual([]);
      expect((await read()).notes).toBe(result.notes);
      const company = await prisma.entity.create({ data: { userId, name: "Fixture" } });
      await storeScheduledResults(
        { userId, targetId: company.id, targetType: "entity" },
        { answer: "New detail", sources: [] },
        new Date(),
      );
      expect((await prisma.entity.findUniqueOrThrow({ where: { id: company.id } })).status).toBe("ENRICHED");
    });
    it("serializes simultaneous company imports and drops invalid sources", async () => {
      const save = () =>
        storeScheduledResults(
          { userId, targetId: null, targetType: null },
          {
            sources: [
              { url: "mailto:hi@example.test" },
              { url: "invalid" },
              { url: "https://www.example.test/research" },
              { url: "https://example.test/other" },
            ],
          },
          new Date(),
        );
      const waves = await Promise.all([save(), save(), save()]);
      expect(waves.flat()).toHaveLength(1);
      expect(waves.flat()[0].domain).toBe("example.test");
    });
    afterEach(async () => {
      if (userId) await prisma.user.delete({ where: { id: userId } });
      vi.unstubAllEnvs();
    });
    async function plan(limit = 24) {
      const draft = await proposeAutopilotPlan(userId, {
        name: "Tests",
        totalCredits: limit,
        allocations: { discovery: limit },
      });
      return approveAutopilotPlan(userId, draft.id, { id: userId, label: "Test" });
    }
    const allocation = (planId: string) =>
      prisma.autopilotAllocation.findFirstOrThrow({ where: { planId, category: "discovery" } });
    const step = (planId: string, key: string, run?: () => Promise<void>, windowStart?: Date | null) =>
      backgroundWork(
        "autopilot",
        () =>
          runAutopilotStep({
            userId,
            planId,
            category: "discovery",
            action: "find_companies",
            cost: 12,
            windowStart,
            run: () => item(key, run),
            summaryFor: () => "one result",
          }),
        userId,
      );
    it("limits 32 racing requests to exactly ten effects and ten audited charges", async () => {
      let effects = 0;
      const attempts = await Promise.allSettled(
        Array.from({ length: 32 }, (_, i) =>
          item(String(i), async () => {
            effects++;
          }),
        ),
      );
      expect(attempts.filter((x) => x.status === "fulfilled")).toHaveLength(10);
      expect(attempts.filter((x) => x.status === "rejected" && x.reason.status === 402)).toHaveLength(22);
      expect(effects).toBe(10);
      expect(await balance()).toMatchObject({ creditsRemaining: 0, heldMicros: 0 });
      const ledger = await prisma.creditLedger.findMany({
        where: { userId },
        orderBy: { balanceAfter: "asc" },
      });
      expect(ledger.map((r) => r.balanceAfter)).toEqual(Array.from({ length: 10 }, (_, i) => 12 * i));
      expect(
        await prisma.salesMeter.count({ where: { userId, state: "paid", ledgerId: { not: null } } }),
      ).toBe(10);
    });
    it("admits one caller per request key, including concurrent retries", async () => {
      let effects = 0;
      const attempts = await Promise.allSettled(
        Array.from({ length: 16 }, () =>
          item("same", async () => {
            effects++;
          }),
        ),
      );
      expect(effects).toBe(1);
      expect(attempts.filter((x) => x.status === "rejected" && x.reason.status === 409)).toHaveLength(15);
      expect((await balance()).creditsRemaining).toBe(108);
    });
    it("blocks a fanout before provider cost, captures only hits, and rejects repeated captures", async () => {
      await set(23);
      const work = vi.fn(async () => {});
      await expect(withCredits(userId, "find_companies", work, { count: 2 })).rejects.toMatchObject({
        status: 402,
      });
      expect(work).not.toHaveBeenCalled();
      await set(60);
      await withCredits(
        userId,
        "find_companies",
        async (pay) => {
          expect(await balance()).toMatchObject({
            creditsRemaining: 0,
            heldMicros: 600000,
            balanceMicros: 600000,
          });
          await expect(pay({ units: 6 })).rejects.toMatchObject({ status: 409 });
          await pay({ units: 2 });
          await expect(pay()).rejects.toMatchObject({ status: 409 });
        },
        { count: 5 },
      );
      expect(await balance()).toMatchObject({ creditsRemaining: 36, heldMicros: 0 });
    });
    it("leaves misses and failed work free", async () => {
      await withCredits(userId, "remember", async () => false);
      await expect(
        item("boom", async () => {
          throw new Error("provider");
        }),
      ).rejects.toThrow("provider");
      expect(await balance()).toMatchObject({ creditsRemaining: 120, heldMicros: 0 });
      expect(await prisma.salesMeter.count({ where: { userId, state: "released" } })).toBe(2);
      expect(await prisma.creditLedger.count({ where: { userId } })).toBe(0);
    });
    it("reclaims a stale hold once and fences a late completion", async () => {
      const call = item("expired", async () => {
        const { count } = await prisma.salesMeter.updateMany({
          where: { userId, state: "held" },
          data: { expiresAt: new Date(0) },
        });
        expect(count).toBe(1);
        await Promise.all([sweepMeters(), sweepMeters()]);
      });
      await expect(call).rejects.toMatchObject({ status: 409 });
      expect(await balance()).toMatchObject({ creditsRemaining: 120, heldMicros: 0 });
    });
    it("uses the actual run receipt across another agent's debit and simultaneous funding", async () => {
      const p = await plan();
      const latch = Promise.withResolvers<void>(),
        running = Promise.withResolvers<void>();
      const task = step(p.id, "measure", async () => {
        running.resolve();
        await latch.promise;
      });
      await running.promise;
      expect(await allocation(p.id)).toMatchObject({ held: 12, spent: 0 });
      await Promise.all([addCredits(userId, 200, { action: "topup", ref: "test" }), item("other")]);
      latch.resolve();
      expect(await task).toMatchObject({ ran: true, creditsSpent: 12 });
      expect(await balance()).toMatchObject({ creditsRemaining: 296, heldMicros: 0 });
      expect(await allocation(p.id)).toMatchObject({ held: 0, spent: 12 });
      expect(await prisma.autopilotRun.findFirst({ where: { planId: p.id } })).toMatchObject({
        creditsSpent: 12,
      });
    });
    it("serializes 16 scheduler replicas and a 32-way race on a two-action plan", async () => {
      const p = await plan();
      const now = new Date();
      const claims = await Promise.all(
        Array.from({ length: 16 }, () => claimAutopilotTick(userId, p.id, now)),
      );
      expect(claims.filter(Boolean)).toHaveLength(1);
      let effects = 0;
      const results = await Promise.all(
        Array.from({ length: 32 }, (_, i) =>
          step(p.id, String(i), async () => {
            effects++;
          }),
        ),
      );
      expect(results.filter((x) => x.ran)).toHaveLength(2);
      expect(effects).toBe(2);
      expect(await allocation(p.id)).toMatchObject({ spent: 24, held: 0 });
      expect(await balance()).toMatchObject({ creditsRemaining: 96, heldMicros: 0 });
    });
    it("refuses new windows over unresolved charges, and work under the old approval", async () => {
      const p = await plan();
      const owner = { id: userId, label: "Test" };
      await step(p.id, "pending", async () => {
        await pauseAutopilotPlan(userId, p.id);
        await expect(approveAutopilotPlan(userId, p.id, owner)).rejects.toMatchObject({ status: 409 });
      });
      const next = await approveAutopilotPlan(userId, p.id, owner);
      expect(+next.windowStart!).toBeGreaterThan(+p.windowStart!);
      const fn = vi.fn(async () => {});
      expect(await step(p.id, "late", fn, p.windowStart)).toMatchObject({ ran: false });
      expect(fn).not.toHaveBeenCalled();
      expect(await allocation(p.id)).toMatchObject({ spent: 0, held: 0 });
    });
    it("requires the current human admin at approval, scheduler claim and charge", async () => {
      const p = await plan();
      await prisma.teamMember.updateMany({ where: { workspaceId: userId }, data: { role: "member" } });
      await expect(claimAutopilotTick(userId, p.id, new Date())).rejects.toMatchObject({ status: 403 });
      const fn = vi.fn(async () => {});
      expect(await step(p.id, "demoted", fn)).toMatchObject({ ran: false });
      expect(fn).not.toHaveBeenCalled();
      await expect(plan()).rejects.toMatchObject({ status: 403 });
    });
  },
);
