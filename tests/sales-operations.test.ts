import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { generateApiKey } from "@/lib/api-auth";
import { operations, operatingWindow, successInterval } from "@/lib/sales/operations";

it("bounds requests to three windows and refuses invalid controls", () => {
  expect(operatingWindow.parse({})).toEqual({ hours: 6, detail: false });
  for (const value of [0, 1.5, -1, "6", 100, true, null])
    expect(operatingWindow.safeParse({ hours: value }).success).toBe(false);
});
it("uses Wilson bounds including small samples and no measurements", () => {
  expect(successInterval(0, 0)).toBeNull();
  expect(successInterval(0, 1)?.lower).toBe(0);
  expect(successInterval(1, 0)?.upper).toBe(1);
  expect(successInterval(1, 0)?.lower).toBeCloseTo(0.20655, 4);
  expect(successInterval(8, 2)?.lower).toBeCloseTo(0.49016, 4);
  expect(successInterval(8, 2)?.upper).toBeCloseTo(0.94332, 4);
  for (let n = 1; n <= 100; n++) {
    for (let k = 0; k <= n; k++) {
      const { rate, lower, upper } = successInterval(k, n - k)!;
      if (lower < 0 || lower > rate || rate > upper || upper > 1) throw Error("Rate outside its interval");
    }
  }
});
const id = () => crypto.randomUUID();
const person = async () => prisma.user.create({ data: { clerkId: id(), email: id() + "@test.invalid" } });
async function sample(run: (userId: string, actor: string, orgId: string) => Promise<void>) {
  const account = await person();
  const actor = await person();
  const orgId = id(),
    userId = account.id;
  try {
    await prisma.admetosWorkspace.create({
      data: { orgId, issuer: "https://issuer.invalid", workspaceId: userId },
    });
    await prisma.teamMember.create({ data: { workspaceId: userId, userId: actor.id, role: "member" } });
    await run(userId, "human:" + actor.id, orgId);
  } finally {
    await prisma.admetosOutbox.deleteMany({ where: { orgId } });
    await prisma.agentCallLog.deleteMany({ where: { userId: { in: [account.id, actor.id] } } });
    await prisma.user.deleteMany({ where: { id: { in: [account.id, actor.id] } } });
  }
}
const past = (ms: number) => new Date(Date.now() - ms);
describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("operations from a real database", () => {
  it("distinguishes no observations, no team and a disconnected org", () =>
    sample(async (userId, actor) => {
      const c = { userId, actor };
      const now = await operations(c, {});
      expect(now.calls).toMatchObject({ total: 0, success: null, latencyMs: null });
      expect(now.fleet).toMatchObject({ projects: 0, ready: 0, slots: 0, held: 0 });
      expect(now.events).toEqual({ pending: 0, dropped: 0, overdue: 0 });
      expect(now.graph).toBeNull();
      expect(now.review).toMatchObject({ unresolved: 0, approvals: 0, maybeSent: 0 });
      await expect(operations({ ...c, actor: "human:" + id() }, {})).rejects.toMatchObject({ status: 403 });
      await prisma.admetosWorkspace.update({ where: { workspaceId: userId }, data: { endedAt: new Date() } });
      await expect(operations(c, {})).rejects.toMatchObject({ status: 403 });
    }));
  it("keeps history separate and never includes results, actor details, arguments or raw addresses", () =>
    sample(async (userId, actor, orgId) => {
      const base = {
        userId,
        tool: "sales_claim",
        allowed: true,
        actorLabel: "PRIVATE",
        createdAt: past(3000),
      };
      await prisma.agentCallLog.createMany({
        data: [
          ...Array.from({ length: 100 }, (_, i) => ({
            ...base,
            surface: "mcp",
            durationMs: i + 1,
            outcome: i < 80 ? "succeeded" : "failed",
          })),
          {
            ...base,
            allowed: false,
            reason: "PRIVATE",
            durationMs: 20000,
            outcome: "denied",
            surface: "internal",
          },
          { ...base },
          { ...base, allowed: false },
          { ...base, outcome: "failed", durationMs: 500, createdAt: past(7200_000) },
          { ...base, tool: "sales_operations" },
          { ...base, tool: "internal_agent" },
          { ...base, userId: actor.slice(6) },
          { ...base, createdAt: past(-60000) },
        ],
      });
      const req = {
        userId,
        orgId,
        keyHash: id(),
        fingerprint: id(),
        actorHash: id(),
        delegated: true,
        operation: "Treg",
        policyVersion: 1,
        ceilingMicros: 50000,
      };
      await prisma.salesResearchRequest.createMany({
        data: [
          { ...req, state: "running", createdAt: past(200000) },
          { ...req, keyHash: id(), state: "reserved", createdAt: past(200000) },
          { ...req, keyHash: id(), state: "uncertain" },
          { ...req, keyHash: id(), state: "running", createdAt: past(86400_000 * 2) },
          { ...req, keyHash: id(), state: "settled", costMicros: 20000 },
        ],
      });
      await prisma.admetosOutbox.createMany({
        data: [
          { orgId, id: id(), envelope: {}, createdAt: past(600_000) },
          { orgId, id: id(), envelope: {}, publishedAt: past(2000) },
          { orgId, id: id(), envelope: {}, droppedAt: past(2000) },
        ],
      });
      await prisma.mailbox.create({
        data: {
          userId,
          email: "PRIVATE@example.invalid",
          credentials: "PRIVATE",
          provider: "SMTP",
          readFailures: 1,
        },
      });
      const contact = await prisma.contact.create({ data: { userId, email: "PRIVATE@test.invalid" } });
      await prisma.outboundEmail.create({
        data: {
          userId,
          contactId: contact.id,
          kind: "COLD",
          status: "MAYBE_SENT",
          toAddr: contact.email!,
          body: "PRIVATE",
          subject: "PRIVATE",
        },
      });
      const report = await operations({ userId, actor }, { hours: 1, detail: true });
      expect(report.calls).toMatchObject({
        total: 103,
        succeeded: 80,
        failed: 20,
        denied: 2,
        unknown: 1,
        mcp: 100,
        internal: 1,
        measured: 100,
        latencyMs: { p50: 50, p95: 95, p99: 99 },
        success: { rate: 0.8 },
      });
      expect(report.calls.tools).toEqual([
        { tool: "sales_claim", total: 103, succeeded: 80, failed: 20, denied: 2, p95: 95 },
      ]);
      expect(report.events).toEqual({ pending: 1, dropped: 1, overdue: 1 });
      expect(report.review).toMatchObject({
        research: 4,
        unresolved: 3,
        maybeSent: 1,
        activeInboxes: 1,
        readingFailed: 1,
      });
      expect(JSON.stringify(report)).not.toContain("PRIVATE");
      const six = await operations({ userId, actor }, {});
      expect(six.calls.total).toBe(104);
      expect(six.calls.tools).toBeUndefined();
    }));
  it("treats expired leases as held and restricts project credentials, observers and names", () =>
    sample(async (userId, actor) => {
      const project = await prisma.salesProject.create({
        data: { userId, name: "PRIVATE", slots: 4, requestKey: id() },
      });
      const projectId = project.id;
      await prisma.salesProject.create({
        data: { userId, name: "idle", slots: 10, paused: true, requestKey: id() },
      });
      const task = { projectId, title: "PRIVATE", kind: "review", requestKey: id() };
      await prisma.salesTask.createMany({
        data: [
          { ...task, state: "leased", leaseUntil: past(1000) },
          { ...task, requestKey: id(), state: "leased", leaseUntil: past(-120000) },
          { ...task, requestKey: id(), state: "ready", dueAt: past(2000) },
          { ...task, requestKey: id(), state: "waiting" },
          { ...task, requestKey: id(), state: "done", updatedAt: past(3600_000 * 2) },
          { ...task, requestKey: id(), state: "done", updatedAt: past(5000) },
          { ...task, requestKey: id(), state: "held" },
        ],
      });
      const data = await operations({ userId, actor }, { detail: true, hours: 1 });
      expect(data.fleet).toMatchObject({
        projects: 2,
        slots: 4,
        paused: 1,
        expired: 1,
        held: 2,
        overdue: 1,
        active: 1,
        ready: 1,
        waiting: 1,
        done: 1,
      });
      expect(data.fleet.items?.[0]?.name).toBe("PRIVATE");
      const key = async (profile: string, projectId: string | null = null) => {
        const { hashedKey, prefix, last4 } = generateApiKey();
        const stored = await prisma.apiKey.create({
          data: {
            userId,
            hashedKey,
            prefix,
            last4,
            name: profile,
            accessProfile: profile,
            expiresAt: past(-300000),
            projectId,
          },
        });
        return { userId, actor: "mcp:" + stored.id };
      };
      const observer = await key("observer");
      const view = await operations(observer, { detail: true });
      expect(view.fleet.items?.[0]?.id).toBe(projectId);
      expect(JSON.stringify(view)).not.toContain("PRIVATE");
      for (const scope of ["worker", "coordinator"]) {
        const scoped = await key(scope, projectId);
        await expect(operations(scoped, {})).rejects.toMatchObject({ status: 403 });
      }
      await prisma.outreachSettings.create({ data: { userId, agentAccessEnabled: false } });
      await expect(operations(observer, {})).rejects.toMatchObject({ status: 403 });
      expect((await operations({ userId, actor }, {})).review.agentAccess).toBe(false);
    }));
});

it.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1" || process.env.SCALAR_MEASURE_OPERATIONS !== "1")(
  "measures a detailed and compact workspace read at 200,000 recorded calls",
  { timeout: 120_000 },
  () =>
    sample(async (userId, actor) => {
      // One synthetic actor per cohort. Refusals are never timed as executions.
      await prisma.$executeRaw`
      INSERT INTO agent_call_logs (id,"userId",tool,surface,allowed,outcome,"durationMs","createdAt")
      SELECT gen_random_uuid()::text,${userId},'sales_test_'||(n%50),
        CASE WHEN n%3=0 THEN 'internal' ELSE 'mcp' END,n%20<>0,
        CASE WHEN n%20=0 THEN 'denied' WHEN n%10=0 THEN 'failed' ELSE 'succeeded' END,
        n%900,(now() at time zone 'UTC') - (interval '1 second' * (1+n%20000))
      FROM generate_series(1,200000) AS g(n)`;
      const times: number[] = [];
      for (const detail of [false, true]) {
        const durations: number[] = [];
        let bytes = 0;
        for (let i = 0; i < 9; i++) {
          const start = performance.now();
          const result = await operations({ userId, actor }, { hours: 6, detail });
          if (i > 0) durations.push(performance.now() - start);
          expect(result.calls).toMatchObject({
            total: 200000,
            measured: 190000,
            succeeded: 180000,
            failed: 10000,
            denied: 10000,
          });
          expect(result.calls.tools?.length ?? 0).toBe(detail ? 8 : 0);
          bytes = Buffer.byteLength(JSON.stringify(result));
        }
        durations.sort((a, b) => a - b);
        times.push(bytes);
        console.log(
          "SCALAR_OPERATIONS",
          JSON.stringify({
            calls: 200000,
            detail,
            bytes,
            observations: durations.length,
            medianMs: Math.round((durations[3] + durations[4]) / 2),
            worstMs: Math.round(durations[7]),
          }),
        );
      }
      expect(times[0]).toBeLessThan(times[1]);
      expect(times[0]).toBeLessThan(1400);
    }),
);
