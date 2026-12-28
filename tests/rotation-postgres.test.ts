import { it, expect, describe, afterEach, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { dueMessages, recoverStuckSends, recoverMail } from "@/lib/outreach/sender";
import { syncDueInboxes, retryInbound } from "@/lib/outreach/inbox-sync";
import { queueHealth } from "@/lib/outreach/queue-health";
import { rowTurns } from "@/lib/outreach/row-turns";
import { runCampaignScheduler } from "@/lib/outreach/campaign-scheduler";
import { OpError } from "@/lib/op-error";
import {
  advance,
  type Bookmark,
  rotate,
  waves,
  primaryTurns,
  planDelivery,
  pruneMailWaves,
} from "@/lib/outreach/rotation";
import { getOutreachSettings } from "@/lib/outreach/settings";

const { write, read } = vi.hoisted(() => ({ write: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/outreach/writer", () => ({ writeStepForEnrollment: write }));
vi.mock("@/lib/outreach/providers", () => ({ providerFor: () => ({ fetchSince: read }) }));

const local = process.env.SCALAR_LOCAL_FIXTURE === "1" && process.env.SCALAR_TEST_DB === "1";
const now = new Date("2026-09-08T10:00:00.000Z");
const ago = (min: number) => new Date(+now - min * 60_000);
const prefix = randomUUID();
const id = (i: number) => prefix + "-" + String(i).padStart(5, "0");
const issuer = "https://accounts-" + prefix + ".test";
const actor = id(99999);
const registration = (v: string) => ({ id: v, email: v + "@fixture.test", clerkId: v });
const seed = async (size: number, paused = 0) => {
  const ids = Array.from({ length: size }, (_, i) => id(i));
  await prisma.user.createMany({ data: [...ids, actor].map(registration) });
  await prisma.admetosWorkspace.createMany({
    data: ids.map((v) => ({ workspaceId: v, issuer, orgId: "org_" + v })),
  });
  await prisma.teamMember.createMany({
    data: ids.map((v) => ({ workspaceId: v, userId: actor, role: "admin" })),
  });
  await prisma.outreachSettings.createMany({
    data: ids.map((userId, i) => ({
      userId,
      sendingPaused: i < paused,
      agentAccessEnabled: true,
      autopilot: true,
      autopilotBy: actor,
      autopilotSince: ago(20),
    })),
  });
  await prisma.contact.createMany({
    data: ids.map((v) => ({ id: v, userId: v, email: v + "@fixture.test" })),
  });
  return ids;
};
const draft = (userId: string) => ({
  userId,
  contactId: userId,
  toAddr: userId + "@fixture.test",
  kind: "COLD" as const,
  status: "APPROVED" as const,
  subject: "Fixture",
  body: "Fixture",
  createdAt: ago(10),
  approvedAt: ago(9),
});
const boxes = async (users: string[], count: number) => {
  const data = users.flatMap((userId) =>
    Array.from({ length: count }, (_, i) => {
      const key = userId + "-" + String(i).padStart(3, "0");
      return {
        userId,
        id: key,
        email: key + "@sender.test",
        credentials: "sealed-fixture",
        provider: "GMAIL" as const,
        createdAt: ago(100 - i),
      };
    }),
  );
  await prisma.mailbox.createMany({ data });
  return data;
};
const measure = (...v: unknown[]) => {
  if (process.env.SCALAR_MEASURE_OPERATIONS) console.log("rotation", ...v);
};

describe.skipIf(!local)("durable outreach turns across workspaces", () => {
  beforeEach(() => {
    vi.stubEnv("ADMETOS_ISSUER", issuer);
  });
  afterEach(async () => {
    await prisma.salesMailWave.deleteMany({ where: { issuer } });
    await prisma.salesRotation.deleteMany({ where: { afterWorkspaceId: { startsWith: prefix } } });
    vi.unstubAllEnvs();
    read.mockReset();
    write.mockReset();
    await prisma.user.deleteMany({ where: { id: { startsWith: prefix } } });
  });
  it("shares a full cycle across overlapping workers and skips 557 paused workspaces", async () => {
    const ids = await seed(1207, 557),
      eligible = ids.slice(557);
    await prisma.outboundEmail.createMany({
      data: ids.flatMap((v) => [
        draft(v),
        { ...draft(v), status: "PENDING_APPROVAL" as const, approvedAt: null },
      ]),
    });
    const started = performance.now();
    const runs = await Promise.all(
      Array.from({ length: 5 }, () => rotate({ queue: "delivery", size: 100, now })),
    );
    const last = await rotate({ queue: "delivery", size: 150, now });
    expect([...runs.flat(), ...last].sort()).toEqual(eligible);
    expect(await rotate({ queue: "delivery", size: 5, now })).toEqual(eligible.slice(0, 5));
    const time = performance.now() - started;
    const policy = await rotate({ queue: "approval", size: 500, now });
    expect(policy).toEqual(eligible.slice(0, 500));
    const start = performance.now();
    const active = await rotate({ queue: "approval", now, size: 150 });
    expect(active).toEqual(eligible.slice(500));
    // An inactive binding, inactive mandate and demoted owner cost no turns.
    await prisma.admetosWorkspace.update({ where: { workspaceId: eligible[0] }, data: { endedAt: now } });
    await prisma.admetosWorkspace.update({
      where: { workspaceId: eligible[1] },
      data: { issuer: "https://another.test" },
    });
    await prisma.outreachSettings.update({
      where: { userId: eligible[2] },
      data: { agentAccessEnabled: false },
    });
    await prisma.teamMember.updateMany({ where: { workspaceId: eligible[3] }, data: { role: "member" } });
    expect(await rotate({ queue: "approval", size: 4, now })).toEqual(eligible.slice(4, 8));
    measure(
      "eligible",
      eligible.length,
      "concurrent delivery cycle ms",
      Math.round(time),
      "policy tail and lifecycle ms",
      Math.round(performance.now() - start),
    );
  });
  it("continues after a stopped wave, isolates exceptions and does not repeat a workspace within a pass", async () => {
    const ids = await seed(13);
    await prisma.outboundEmail.createMany({ data: ids.map(draft) });
    const issued = await rotate({ queue: "delivery", size: 4, now });
    const turns: string[] = [];
    const result = await waves(
      "delivery",
      100,
      now,
      async (userId) => {
        turns.push(userId);
        if (userId === ids[4]) throw new Error("provider unavailable");
      },
      performance.now() + 30000,
    );
    expect(result).toEqual({ resumed: 0, tenants: 13, errors: 1, interrupted: false });
    expect(turns[0]).not.toBe(issued[0]);
    expect(turns.slice(-4)).toEqual(issued);
    expect([...turns].sort()).toEqual(ids);
    const ended = await waves(
      "delivery",
      10,
      now,
      async () => {
        throw Error("unreachable");
      },
      performance.now() - 1,
    );
    expect(ended).toEqual({ resumed: 0, tenants: 0, errors: 0, interrupted: true });
    await prisma.user.delete({ where: { id: issued.at(-1)! } });
    expect(await rotate({ queue: "delivery", now, size: 1 })).toEqual([ids[4]]);
  });
  it("records only the last unfinished primary group and rechecks access before resuming", async () => {
    const owners = await seed(20);
    await prisma.outboundEmail.createMany({ data: owners.map(draft) });
    const seen: string[][] = [];
    await expect(
      primaryTurns({
        queue: "delivery",
        limit: 12,
        now,
        end: performance.now() + 30000,
        concurrency: 4,
        service: async (group) => {
          seen.push(group);
          if (seen.length === 2) throw Error("simulated process loss");
          return true;
        },
      }),
    ).rejects.toThrow("simulated process loss");
    expect(seen).toEqual([owners.slice(0, 4), owners.slice(4, 8)]);
    const lost = await prisma.salesMailWave.findMany({ where: { issuer } });
    expect(lost).toHaveLength(1);
    expect(lost[0].workspaceIds).toEqual(owners.slice(4, 8));
    expect(lost[0].retryAt.getTime()).toBeGreaterThan(Date.now() + 120000);
    const calls: string[] = [];
    const options = {
      queue: "delivery" as const,
      now,
      limit: 4,
      perTenant: 1,
      end: performance.now() + 30000,
      visit: async (owner: string) => {
        calls.push(owner);
      },
    };
    expect(await rowTurns(options)).toMatchObject({ resumed: 0, attempts: 4 });
    expect(calls.splice(0)).toEqual(owners.slice(8, 12));
    await prisma.salesMailWave.update({ where: { id: lost[0].id }, data: { retryAt: new Date(0) } });
    vi.stubEnv("ADMETOS_ISSUER", issuer + "-other");
    expect(await rowTurns(options)).toMatchObject({ resumed: 0, attempts: 0 });
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    await prisma.admetosWorkspace.updateMany({ where: { workspaceId: owners[4] }, data: { endedAt: now } });
    await prisma.outreachSettings.update({ where: { userId: owners[5] }, data: { sendingPaused: true } });
    await prisma.outboundEmail.updateMany({
      where: { userId: owners[6] },
      data: { notBefore: new Date(+now + 100000) },
    });
    expect(await rowTurns(options)).toMatchObject({ resumed: 1, attempts: 4 });
    expect(calls.splice(0)).toEqual([owners[7], ...owners.slice(12, 15)]);
    expect(await prisma.salesMailWave.count({ where: { issuer } })).toBe(0);
    expect(await rowTurns(options)).toMatchObject({ resumed: 0, attempts: 4 });
    expect(calls).toEqual(owners.slice(15, 19));
  });
  it("divides a missed wave between smaller pages and retires each recovery opportunity once", async () => {
    const owners = await seed(20);
    await prisma.outboundEmail.createMany({ data: owners.map(draft) });
    const pass = randomUUID();
    expect(await rotate({ queue: "delivery", now, size: 4, pass })).toEqual(owners.slice(0, 4));
    const elapsed = { retryAt: new Date(0) };
    const get = () => prisma.salesMailWave.findUnique({ where: { id: pass } });
    await prisma.salesMailWave.update({ where: { id: pass }, data: elapsed });
    const calls: string[] = [];
    const check = (n: number) =>
      waves(
        "delivery",
        n,
        now,
        async (id) => {
          calls.push(id);
        },
        performance.now() + 20000,
      );
    expect(await check(1)).toMatchObject({ resumed: 1, tenants: 1 });
    expect((await get())?.workspaceIds).toEqual(owners.slice(1, 4));
    const concurrent = await Promise.all([check(4), check(4)]);
    expect(concurrent.reduce((sum, r) => sum + r.resumed, 0)).toBe(3);
    expect(calls.sort()).toEqual(owners.slice(0, 9));
    expect(await get()).toBeNull();
    // A second loss on the one extra opportunity cannot trap the queue.
    const next = await rotate({ queue: "delivery", now, size: 4, pass });
    await prisma.salesMailWave.update({ where: { id: pass }, data: elapsed });
    const interrupted = await primaryTurns({
      queue: "delivery",
      now,
      limit: 4,
      end: performance.now() + 30000,
      concurrency: 4,
      service: async (ids) => {
        expect(ids).toEqual(next);
        return false;
      },
    });
    expect(interrupted.resumed).toBe(4);
    expect(await get()).toBeNull();
    expect(await check(4)).toMatchObject({ resumed: 0, tenants: 4 });
    expect(calls.slice(-4)).toEqual(owners.slice(13, 17));
  });
  it("partitions every eligible workspace once without exporting identifiers to the scheduler", async () => {
    const ids = await seed(263, 19);
    expect(await planDelivery(8, now)).toEqual({ count: 8, active: [] });
    await prisma.outboundEmail.createMany({ data: ids.map(draft) });
    await prisma.admetosWorkspace.updateMany({ where: { workspaceId: ids[19] }, data: { endedAt: now } });
    await prisma.outboundEmail.updateMany({
      where: { userId: ids[20] },
      data: { notBefore: new Date(+now + 60000) },
    });
    await prisma.admetosWorkspace.updateMany({
      where: { workspaceId: ids[21] },
      data: { issuer: issuer + "-other" },
    });
    for (const count of [1, 2, 4, 8, 16, 32]) {
      const plan = await planDelivery(count, now);
      expect(JSON.stringify(plan)).not.toContain(prefix);
      expect(plan.active.length).toBeLessThanOrEqual(count);
      const parts = await Promise.all(
        plan.active.map((index) =>
          rotate({
            queue: "delivery",
            now,
            size: 500,
            lane: { count, index },
          }),
        ),
      );
      expect(parts.flat().sort()).toEqual(ids.slice(22));
      for (const owners of parts) expect(owners.length).toBeGreaterThan(0);
    }
    const one = ids[22];
    await prisma.outreachSettings.updateMany({
      where: { userId: { in: ids.slice(23) } },
      data: { sendingPaused: true },
    });
    const plan = await planDelivery(16, now);
    expect(plan.active).toHaveLength(1);
    await prisma.outreachSettings.update({ where: { userId: one }, data: { sendingPaused: true } });
    expect(
      await rotate({ queue: "delivery", now, size: 20, lane: { count: 16, index: plan.active[0] } }),
    ).toEqual([]);
    expect(await planDelivery(16, now)).toEqual({ count: 16, active: [] });
  }, 30000);
  it("resumes only its assigned partition and drops an ineligible pending owner", async () => {
    const ids = await seed(41);
    await prisma.outboundEmail.createMany({ data: ids.map(draft) });
    const lanes = [0, 1].map((index) => ({ count: 2, index }));
    const buckets = await Promise.all(
      lanes.map((lane) => rotate({ queue: "delivery", lane, size: 100, now })),
    );
    expect(buckets.flat().sort()).toEqual(ids);
    const pass = randomUUID();
    const issued = await rotate({ queue: "delivery", lane: lanes[0], now, size: 4, pass });
    expect(issued).toHaveLength(4);
    await prisma.salesMailWave.update({
      where: { id: pass },
      data: { retryAt: new Date(0), workspaceIds: [...issued, buckets[1][0]] },
    });
    await prisma.outreachSettings.update({ where: { userId: issued[0] }, data: { sendingPaused: true } });
    const calls: string[] = [];
    const check = (i: number) =>
      rowTurns({
        queue: "delivery",
        lane: lanes[i],
        limit: 4,
        perTenant: 1,
        now,
        end: performance.now() + 20000,
        visit: async (owner) => {
          calls.push(owner);
        },
      });
    expect(await check(1)).toMatchObject({ resumed: 0, attempts: 4 });
    expect(calls.splice(0).every((owner) => buckets[1].includes(owner))).toBe(true);
    expect(await check(0)).toMatchObject({ resumed: 3, attempts: 4 });
    expect(calls.slice(0, 3)).toEqual(issued.slice(1));
    expect(calls.splice(0).every((owner) => buckets[0].includes(owner))).toBe(true);
    expect(await check(0)).toMatchObject({ resumed: 0, attempts: 4 });
    expect(calls.every((owner) => buckets[0].includes(owner))).toBe(true);
    expect(await prisma.salesMailWave.count({ where: { issuer } })).toBe(0);
  });
  it("retires abandoned scheduling hints after a day without touching current work or its cursor", async () => {
    const owners = await seed(12);
    await prisma.outboundEmail.createMany({ data: owners.map(draft) });
    const pass = randomUUID();
    const lane = { count: 4, index: 0 };
    const old = await rotate({ queue: "delivery", now, size: 4, pass });
    const active = await rotate({ queue: "delivery", now, size: 4, pass: randomUUID() });
    const selected = await rotate({ queue: "delivery", now, size: 4, pass: randomUUID(), lane });
    expect(old.length + active.length).toBe(8);
    await prisma.salesMailWave.update({ where: { id: pass }, data: { retryAt: new Date(0) } });
    await pruneMailWaves();
    const receipts = await prisma.salesMailWave.findMany({ where: { issuer } });
    expect(receipts).toHaveLength(selected.length ? 2 : 1);
    expect(receipts.some((r) => r.id === pass)).toBe(false);
    expect(await rotate({ queue: "delivery", now, size: 4 })).toEqual(owners.slice(8));
    expect(await prisma.outboundEmail.count({ where: { userId: { in: owners }, status: "APPROVED" } })).toBe(
      12,
    );
  });
  it("rotates surplus slots instead of handing them to the same prefix at every reset", async () => {
    const ids = await seed(3);
    await boxes(ids, 8);
    const visits = new Map(ids.map((v) => [v, 0]));
    for (let n = 0; n < 12; n++) {
      const active = new Set<string>();
      const seen = new Set<string>();
      const report = await rowTurns({
        queue: "inbox",
        now,
        limit: 5,
        perTenant: 5,
        end: performance.now() + 10000,
        visit: async (user, id) => {
          expect(active.has(user)).toBe(false);
          expect(seen.has(id)).toBe(false);
          active.add(user);
          seen.add(id);
          visits.set(user, visits.get(user)! + 1);
          await Promise.resolve();
          active.delete(user);
        },
      });
      expect(report).toMatchObject({ attempts: 5, errors: 0, tenants: 3 });
      const counts = [...visits.values()];
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    }
    expect([...visits.values()]).toEqual([20, 20, 20]);
    let old: Bookmark | undefined;
    const head = await rotate({
      queue: "inbox",
      size: 1,
      now,
      capture: (v) => {
        old = v;
      },
    });
    const newer = await rotate({ queue: "inbox", size: 1, now });
    expect(old).toBeDefined();
    expect(await advance(old, [ids.find((x) => x !== head[0] && x !== newer[0])!])).toBeUndefined();
    const tail = await rotate({ queue: "inbox", size: 1, now });
    expect(new Set([...head, ...newer, ...tail]).size).toEqual(3);
  });
  it("matches an independent allocation for uneven demand, changing limits and stopped work", async () => {
    const users = await seed(9);
    const available = [39, 1, 2, 18, 6, 37, 2, 1, 4];
    for (const [i, owner] of users.entries()) await boxes([owner], available[i]);
    const offered = new Map(users.map((owner, i) => [owner, i]));
    // Given demand d[i] and per-owner quota q, a whole round k can
    // consume exactly sum(min(k,d[i],q)). The remaining slots go to
    // distinct owners still short of both demand and quota.
    let cases = 0;
    for (const limit of [1, 4, 7, 9, 10, 19, 28, 40, 56, 75, 99, 130, 250]) {
      for (const quota of [1, 3, 17, 38]) {
        const capacity = available.map((n) => Math.min(n, quota));
        const used = users.map(() => 0);
        const ids = new Set<string>();
        const result = await rowTurns({
          queue: "inbox",
          now,
          limit,
          perTenant: quota,
          end: performance.now() + 20000,
          visit: async (owner, key) => {
            ids.add(key);
            used[offered.get(owner)!]++;
          },
        });
        const demand = (k: number) => capacity.reduce((s, n) => s + Math.min(k, n), 0);
        let complete = 0;
        while (complete < quota && demand(complete + 1) <= limit) complete++;
        const target = Math.min(limit, demand(quota));
        expect(result).toMatchObject({ attempts: target, errors: 0, interrupted: false });
        expect(ids.size).toBe(target);
        for (const [i, n] of used.entries()) {
          expect(n).toBeGreaterThanOrEqual(Math.min(complete, capacity[i]));
          expect(n).toBeLessThanOrEqual(Math.min(complete + 1, capacity[i]));
        }
        cases++;
      }
    }
    const skipped = users[0];
    const calls: string[] = [];
    const partial = await rowTurns({
      queue: "inbox",
      now,
      limit: 64,
      perTenant: 40,
      end: performance.now() + 30000,
      visit: async (owner) => {
        calls.push(owner);
        if (owner === skipped) return "stop" as const;
      },
    });
    expect(partial.attempts).toBe(64);
    expect(calls.filter((id) => id === skipped)).toHaveLength(1);
    measure("allocation oracle", cases, "uneven capacities", available.length);
  }, 60000);
  it("preserves the primary page when scarce time ends partway through secondary checks", async () => {
    const owners = await seed(16);
    await boxes(owners, 6);
    const first = new Set<string>();
    const second = new Set<string>();
    for (const active of [first, second]) {
      const result = await rowTurns({
        queue: "inbox",
        now,
        tenantLimit: 8,
        limit: 10,
        perTenant: 6,
        end: performance.now() + 20000,
        visit: async (owner) => {
          active.add(owner);
        },
      });
      expect(result.attempts).toBe(10);
    }
    expect(new Set([...first, ...second]).size).toBe(16);
  });
  it("limits a large campaign, skips future starts and retries the oldest unserved enrollment first", async () => {
    const [a, b, c] = await seed(3);
    const contacts = Array.from({ length: 51 }, (_, i) => ({
      userId: a,
      id: id(200 + i),
      email: "a" + i + "@example.test",
    }));
    await prisma.contact.createMany({ data: contacts });
    await prisma.campaign.createMany({
      data: [a, b, c].map((userId) => ({ id: userId, userId, name: "test", status: "ACTIVE" as const })),
    });
    const due = contacts.map(({ id: contactId }, i) => ({
      id: contactId,
      contactId,
      campaignId: a,
      userId: a,
      createdAt: ago(70 - i),
    }));
    await prisma.campaignEnrollment.createMany({
      data: [
        ...due,
        { contactId: b, id: b, campaignId: b, userId: b, nextStep: 0, nextDueAt: ago(-1) },
        { contactId: c, id: c, campaignId: c, userId: c, nextStep: 0, createdAt: ago(10) },
      ],
    });
    write.mockImplementation(async (userId: string) => {
      if (userId === c) throw new OpError("Insufficient funds", 402);
      return { status: "written" };
    });
    const first = await runCampaignScheduler(now);
    expect(first).toMatchObject({ scanned: 26, written: 25, waiting: 1, errors: 0, tenantsCapped: [a] });
    expect(write.mock.calls.some(([owner]) => owner === c)).toBe(true);
    expect(write.mock.calls.some(([owner]) => owner === b)).toBe(false);
    expect(write.mock.calls.filter(([owner]) => owner === a).map(([, key]) => key)).toEqual(
      due.slice(0, 25).map((x) => x.id),
    );
    write.mockClear();
    await runCampaignScheduler(now);
    expect(write.mock.calls.filter(([owner]) => owner === a).map(([, key]) => key)).toEqual(
      due.slice(25, 50).map((x) => x.id),
    );
    const unoffered = await prisma.campaignEnrollment.findMany({ where: { userId: a, lastOfferedAt: null } });
    expect(unoffered.map((x) => x.id)).toEqual([due[50].id]);
  });
  it("recovers replies in small workspaces while a noisy inbox is down, without attempting external delivery", async () => {
    const ids = await seed(4);
    const all = await boxes(ids, 2);
    const [a, b, c, d] = ids;
    await prisma.admetosWorkspace.update({ where: { workspaceId: d }, data: { endedAt: now } });
    read.mockImplementation(async (box: { userId: string }) => {
      if (box.userId === a) throw new Error("fixture unavailable");
      return { messages: [], cursor: "ok" };
    });
    expect(await syncDueInboxes(3)).toMatchObject({ mailboxes: 3, failed: 1, tenants: 3 });
    expect(read.mock.calls.map(([box]) => box.userId).sort()).toEqual([a, b, c]);
    expect(await syncDueInboxes(3)).toMatchObject({ mailboxes: 3, failed: 1, tenants: 3 });
    expect(new Set(read.mock.calls.map(([box]) => box.id)).size).toEqual(6);
    const rows = all
      .filter((_, i) => i % 2 === 0)
      .flatMap((box) =>
        Array.from({ length: box.userId === a ? 40 : 1 }, (_, i) => ({
          userId: box.userId,
          mailboxId: box.id,
          providerMessageId: "r" + i,
          direction: "INBOUND" as const,
          senderDomainVerified: false,
          fromAddr: "buyer" + i + "@example.test",
          subject: "Updates",
          body: "Thank you",
          createdAt: ago(box.userId === a ? 200 : 20),
          receivedAt: ago(10),
        })),
      );
    await prisma.mailMessage.createMany({ data: rows });
    expect(await retryInbound(3)).toMatchObject({ tenants: 3, handled: 3, failed: 0 });
    const done = await prisma.mailMessage.findMany({
      where: { userId: { in: ids }, intent: { not: null } },
      select: { userId: true },
    });
    expect(done.map((r) => r.userId).sort()).toEqual([a, b, c]);
    expect(await prisma.outboundEmail.count({ where: { userId: { in: ids } } })).toBe(0);
  });
  it("reports due age separately from recent worker checks without leaking rows across workspaces", async () => {
    const [v, other] = await seed(2);
    await boxes([v], 1);
    const waiting = { ...draft(v), approvedAt: ago(65), createdAt: ago(70), lastAttemptAt: ago(3) };
    await prisma.outboundEmail.createMany({
      data: [
        waiting,
        { ...waiting, approvedAt: ago(20), notBefore: ago(10), lastAttemptAt: null },
        { ...waiting, notBefore: ago(-1) },
        { ...waiting, claimedAt: ago(24), status: "SENDING" },
        { ...waiting, createdAt: ago(14), status: "PENDING_APPROVAL", approvedAt: null },
        { ...waiting, kind: "LEAD_ANSWER", status: "PENDING_APPROVAL", approvedAt: null },
        { ...waiting, status: "SENT", mirrorPending: true, sentAt: ago(60), updatedAt: ago(20) },
        { ...draft(other), createdAt: ago(1111), approvedAt: ago(1000) },
      ],
    });
    const report = await queueHealth(prisma, v, now);
    expect(report.map((r) => r.queue)).toEqual([
      "reply",
      "inbox",
      "writing",
      "approval",
      "delivery",
      "claim",
      "history",
    ]);
    expect(report.find((r) => r.queue === "delivery")).toMatchObject({
      due: 2,
      late: 1,
      oldestSeconds: 65 * 60,
      uncheckedSeconds: 600,
    });
    expect(report.find((r) => r.queue === "approval")).toMatchObject({ due: 1, late: 1 });
    expect(report.find((r) => r.queue === "history")).toMatchObject({ due: 1, late: 1 });
    expect(report.find((r) => r.queue === "claim")).toMatchObject({ due: 1, late: 1 });
    expect(report.find((r) => r.queue === "inbox")).toMatchObject({ due: 1, late: 1 });
    expect(report.find((r) => r.queue === "writing")).toMatchObject({ due: 0, late: 0, oldestSeconds: null });
    expect(JSON.stringify(report)).not.toContain(prefix);
    await prisma.outreachSettings.update({
      where: { userId: v },
      data: { sendingPaused: true, agentMayBuy: false },
    });
    const paused = await queueHealth(prisma, v, now);
    expect(paused.find((r) => r.queue === "delivery")).toMatchObject({
      due: 2,
      late: null,
      blocked: "paused",
    });
    expect(paused.find((r) => r.queue === "writing")).toMatchObject({ late: null, blocked: "spend" });
  });
  it("gives fresh replies a bounded head start then rotates stalled rows behind untried work", async () => {
    const [v] = await seed(1);
    const old = await prisma.outboundEmail.create({
      data: { ...draft(v), createdAt: ago(60), approvedAt: ago(50) },
    });
    const blocked = await prisma.outboundEmail.create({
      data: { ...draft(v), createdAt: ago(55), approvedAt: ago(50), lastAttemptAt: ago(1) },
    });
    const retry = await prisma.outboundEmail.create({
      data: { ...draft(v), kind: "LEAD_ANSWER", lastAttemptAt: ago(4) },
    });
    const recent = await prisma.outboundEmail.create({
      data: { ...draft(v), kind: "REPLY", createdAt: ago(1), approvedAt: ago(1) },
    });
    const fresh = await prisma.outboundEmail.create({ data: draft(v) });
    await prisma.outboundEmail.create({ data: { ...draft(v), notBefore: ago(-1) } });
    const ordered = await dueMessages(v, now, 20);
    expect(ordered.map((r) => r.id)).toEqual([old, recent, fresh, retry, blocked].map((r) => r.id));
    expect(await dueMessages(v, now, 0)).toEqual([]);
    expect((await getOutreachSettings(v)).agentAccessEnabled).toBe(true);
  });
  it("rechecks interrupted unreserved claims while preserving legacy and in-flight uncertainty", async () => {
    const [v, other] = await seed(2);
    const claim = { ...draft(v), status: "SENDING" as const, claimedAt: ago(45), lastAttemptAt: ago(45) };
    const rows = await Promise.all(
      [
        claim,
        { ...claim, sentAt: ago(44) },
        { ...claim, lastAttemptAt: null },
        { ...claim, claimedAt: ago(3) },
        { ...claim, contactId: other, userId: other },
        { ...claim, lastAttemptAt: ago(65) },
      ].map((data) => prisma.outboundEmail.create({ data })),
    );
    expect(await recoverMail({ now, userId: v })).toEqual({
      recovered: 4,
      claims: { returned: 1, uncertain: 3, errors: 0, interrupted: false },
      history: { checked: 0, written: 0, errors: 0, interrupted: false },
    });
    expect(await recoverStuckSends(now, v)).toBe(0);
    const after = await Promise.all(
      rows.map(({ id }) => prisma.outboundEmail.findUniqueOrThrow({ where: { id } })),
    );
    expect(after.map((r) => r.status)).toEqual([
      "APPROVED",
      "MAYBE_SENT",
      "MAYBE_SENT",
      "SENDING",
      "SENDING",
      "MAYBE_SENT",
    ]);
    expect(after[0].claimedAt).toBeNull();
    expect(after[1].sentAt).toEqual(ago(44));
    expect(await recoverMail({ now })).toMatchObject({
      recovered: 1,
      claims: { returned: 1, uncertain: 0, errors: 0, interrupted: false },
    });
    expect(await recoverStuckSends(now)).toBe(0);
    expect(await dueMessages(v, now, 20)).toEqual([{ id: rows[0].id }]);
  });
});
