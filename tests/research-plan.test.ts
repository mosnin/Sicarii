import { randomBytes, randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  configureResearch,
  researchSummary,
  reconcileResearch,
  fingerprint,
} from "@/lib/sales/research-ledger";
import { runPaid } from "@/lib/sales/research-execution";
import { detail } from "@/lib/sales/work-read";
import { operations } from "@/lib/sales/operations";
import { review } from "@/lib/sales/research-review";
import { withdrawWork, withdrawSchedules, lockMembership } from "@/lib/sales/authority";
import { updateOutreachSettings } from "@/lib/outreach/settings";
import { propose, decide, type Caller } from "@/lib/sales/plans/control";
import { readPlans } from "@/lib/sales/plans/read";
import { runPlan, duePlans } from "@/lib/sales/plans/worker";
import { day, bounds, type Spec } from "@/lib/sales/plans/spec";
import type { ResearchAnswer, ResearchRequest } from "@/lib/admetos/research";

const uid = () => randomUUID().replaceAll("-", "");
const prices: Record<string, number> = {
  "treg.companies.search": 0,
  "treg.companies.enrich": 740,
  "treg.people.search": 0,
  "treg.people.enrich": 855,
};
const base: Spec = {
  name: "Automation leads",
  industry: "Robotics",
  country: "US",
  accounts: 1,
  title: "Director",
  people: 2,
  enrich: true,
  cadence: "once",
  runs: 1,
  maxCallMicros: 1000,
  maxRunMicros: 3000,
};
const simple: Spec = {
  name: "Single domain",
  domain: "acme.test",
  accounts: 1,
  people: 0,
  enrich: false,
  cadence: "once",
  runs: 1,
  maxCallMicros: 1000,
  maxRunMicros: 1000,
};
const issuer = "https://accounts.example.test";
const policy = { revision: 0, dailyMicros: 65000, agentDailyMicros: 32000, maxCallMicros: 3000 };
const account = (domain = "acme.test") => ({ domain, name: "Acme", industry: "Robotics", country: "US" });
const person = (name: string, domain = "acme.test") => ({
  full_name: name,
  job_title: "Director",
  company_domain: domain,
  work_email: name.split(" ")[0].toLowerCase() + "@" + domain,
});
const response = (r: ResearchRequest): ResearchAnswer => {
  const { tool, arguments: q } = r.body as { tool: string; arguments: Record<string, string> };
  const output =
    tool === "treg.companies.search"
      ? [account(), account("firm.test")]
      : tool === "treg.companies.enrich"
        ? account(q.domain)
        : tool === "treg.people.search"
          ? [person("Casey Hayes", q.company_domain), person("Robin Carter", q.company_domain)]
          : person(q.full_name, q.domain);
  return {
    ok: true,
    value: {
      result: { tool, output: { output, raw: "unmatched" } },
      receipt: { id: "rsr_" + uid(), costMicros: prices[tool] },
    },
  };
};
const approve = (id: string, spec: Spec = base, revision = 0) => ({
  id,
  revision,
  specHash: fingerprint(spec),
  confirmMicros: bounds(spec).lifetimeMicros,
});
describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "Treg plan authority in disposable PostgreSQL",
  () => {
    let userId: string, orgId: string, admin: Caller, agent: Caller;
    const port = (
      send: (r: ResearchRequest) => Promise<ResearchAnswer> = async (r) => response(r),
      transform: (r: ResearchRequest) => ResearchRequest = (r) => r,
    ) => {
      const transport = vi.fn(send);
      const catalogDescribe = vi.fn(async (_: string, id: string) => ({
        id,
        callable: true,
        costMicros: prices[id],
      }));
      const catalogCall = vi.fn(
        async (
          _: string,
          q: {
            tool: string;
            arguments?: Record<string, unknown>;
            maxCostMicros?: number;
            requestKey?: string;
          },
        ) => {
          const { requestKey, ...body } = q;
          return runPaid(
            userId,
            orgId,
            transform({ method: "POST", path: "/v1/catalog/call", body }),
            requestKey,
            transport,
          );
        },
      );
      return { catalogDescribe, catalogCall, transport };
    };
    const plan = async (spec = base) => {
      const draft = await propose(agent, { key: uid(), ...spec });
      return decide(admin, "approve", approve(draft.id, spec));
    };
    const stored = (id: string) =>
      prisma.salesResearchPlan.findUniqueOrThrow({
        where: { id },
        include: {
          runs: { orderBy: { ordinal: "asc" }, include: { steps: { include: { request: true } } } },
        },
      });
    beforeEach(async () => {
      vi.stubEnv("ADMETOS_ISSUER", issuer);
      vi.stubEnv("ADMETOS_CLIENT_ID", "scalar");
      vi.stubEnv("ADMETOS_CLIENT_SECRET", uid());
      vi.stubEnv("RESEARCH_URL", "https://research.example.test");
      vi.stubEnv("SCALAR_RESEARCH_CACHE_KEY", randomBytes(32).toString("base64"));
      userId = (
        await prisma.user.create({ data: { clerkId: "test-" + uid(), email: uid() + "@example.test" } })
      ).id;
      orgId = "org_" + uid();
      await prisma.admetosWorkspace.create({ data: { workspaceId: userId, orgId, issuer } });
      await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
      admin = { userId, actor: "human:" + userId };
      agent = { userId, actor: "mcp:admetos:agt_" + uid() };
      await configureResearch(admin, policy);
    });
    afterEach(async () => {
      vi.unstubAllEnvs();
      await prisma.suppression.deleteMany({ where: { userId } });
      await prisma.user.delete({ where: { id: userId } });
    });
    it("deduplicates proposals and requires a live human admin to accept the exact terms", async () => {
      const input = { ...base, key: uid() };
      const rows = await Promise.all(Array.from({ length: 8 }, () => propose(agent, input)));
      const id = rows[0].id;
      expect(new Set(rows.map((p) => p.id))).toHaveLength(1);
      expect(rows.filter((p) => !p.replayed)).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "draft", steps: 5, lifetimeMicros: 3000 });
      await expect(propose(agent, { ...input, runs: 2, cadence: "daily" })).rejects.toMatchObject({
        status: 409,
      });
      expect((await runPlan(id, userId, port())).state).toBe("skipped");
      expect(await duePlans()).not.toContain(id);
      const terms = approve(id);
      for (const actor of [
        agent,
        { userId, actor: "internal:" + userId },
        { userId, actor: "human:" + uid() },
      ])
        await expect(decide(actor, "approve", terms)).rejects.toMatchObject({ status: 403 });
      await expect(decide({ ...admin, userId: uid() }, "approve", terms)).rejects.toMatchObject({
        status: 404,
      });
      await expect(decide(admin, "approve", { ...terms, confirmMicros: 2999 })).rejects.toMatchObject({
        status: 409,
      });
      await expect(decide(admin, "approve", { ...terms, specHash: "0".repeat(64) })).rejects.toMatchObject({
        status: 409,
      });
      const { projectId } = await decide(admin, "approve", terms);
      expect(projectId).toBeTruthy();
      await expect(decide(admin, "approve", terms)).rejects.toMatchObject({ status: 409 });
      expect(await duePlans()).toContain(id);
      expect(await prisma.salesResearchDecision.count({ where: { userId, operation: id } })).toBe(2);
    });
    it("resists competing workers, records each cost once and creates review work without adding contacts", async () => {
      const { id, projectId } = await plan();
      const adapter = port();
      const states = await Promise.all(Array.from({ length: 10 }, () => runPlan(id, userId, adapter, 6)));
      expect(states.filter((s) => s.state === "finished")).toEqual([{ state: "finished", reviews: 1 }]);
      expect(states.filter((s) => s.state === "skipped")).toHaveLength(9);
      expect(adapter.transport).toHaveBeenCalledTimes(5);
      const p = await stored(id);
      expect(p).toMatchObject({ completed: 1, status: "complete", reason: "matched", nextRunAt: null });
      expect(p.runs).toHaveLength(1);
      expect(p.runs[0]).toMatchObject({ matched: 2, companies: 1, reviews: 1, lease: null });
      const steps = p.runs[0].steps;
      expect(steps).toHaveLength(5);
      for (const s of steps) {
        expect(s.request).toMatchObject({
          userId,
          orgId,
          delegated: true,
          state: "settled",
          ceilingMicros: Math.max(1, prices[s.request.operation]),
        });
        expect(s.request.sealedResult).not.toContain("acme.test");
      }
      const linked = steps.find((s) => s.taskId)!;
      expect(linked.slot).toBe("company.0");
      const summary = await readPlans(agent, { id });
      expect(summary.items[0]).toMatchObject({
        spentMicros: 2450,
        heldMicros: 0,
        unresolved: 0,
        calls: 5,
        spec: base,
        run: { companies: 1, people: 2, reviews: 1, ordinal: 1, steps: 5 },
      });
      expect(summary.items[0]).not.toHaveProperty("specHash");
      expect(summary.items[0].run).not.toHaveProperty("receipts");
      expect(JSON.stringify(summary)).not.toContain("Casey");
      const operator = await readPlans(admin, { id, run: 1 });
      expect(operator.items[0].run?.receipts).toHaveLength(5);
      expect(operator.items[0].run?.receipts?.find((s) => s.taskId)).toMatchObject({
        slot: "company.0",
        taskId: linked.taskId,
        id: linked.requestId,
        reviewUntil: expect.any(Date),
      });
      const task = await prisma.salesTask.findUniqueOrThrow({ where: { id: linked.taskId! } });
      expect(task).toMatchObject({ projectId, kind: "review", state: "ready", dueAt: expect.any(Date) });
      expect(task.title).not.toContain("acme");
      const inspect = { projectId: projectId!, taskId: task.id };
      expect((await detail(admin, inspect)).schedule).toMatchObject({
        run: 1,
        planId: id,
        requestId: linked.requestId,
      });
      expect((await detail(agent, inspect)).schedule).toEqual({ run: 1 });
      expect(await review(admin, linked.requestId)).toMatchObject({ companies: [account()] });
      expect(await prisma.contact.count({ where: { userId } })).toBe(0);
      expect(await researchSummary(admin, true)).toMatchObject({
        spent: 2450,
        held: 0,
        unresolved: 0,
        agentSpent: 2450,
      });
      expect(await runPlan(id, userId, adapter)).toEqual({ state: "skipped" });
    });
    it("recovers from a worker loss, preserves terms after a pause and never repeats a purchase", async () => {
      const spec = { ...base, runs: 2, cadence: "daily" as const };
      const { id, revision } = await plan(spec);
      const adapter = port();
      expect(await runPlan(id, userId, adapter, 2)).toEqual({ state: "progress" });
      const initial = await stored(id);
      const run = initial.runs[0];
      expect(run.steps).toHaveLength(2);
      await prisma.salesResearchRun.update({
        where: { id: run.id },
        data: { lease: uid(), leaseUntil: new Date(Date.now() - 1) },
      });
      expect(await runPlan(id, userId, adapter, 4)).toEqual({ state: "finished", reviews: 1 });
      expect(adapter.transport).toHaveBeenCalledTimes(5);
      const p = await stored(id);
      expect(p.status).toBe("active");
      expect(p.nextRunAt!.getTime() - Date.now()).toBeGreaterThan(day - 5000);
      await expect(decide(agent, "pause", { id, revision })).rejects.toMatchObject({ status: 409 });
      const paused = await decide(agent, "pause", { id, revision: p.revision });
      await decide(admin, "approve", approve(id, spec, paused.revision));
      expect(await stored(id)).toMatchObject({
        completed: 1,
        expiresAt: initial.expiresAt,
        nextRunAt: p.nextRunAt,
      });
      expect((await runPlan(id, userId, adapter)).state).toBe("skipped");
      await prisma.salesResearchPlan.update({ where: { id }, data: { nextRunAt: new Date(0) } });
      expect(await runPlan(id, userId, adapter, 6)).toEqual({ state: "finished", reviews: 1 });
      expect((await stored(id)).runs).toHaveLength(2);
      expect(adapter.transport).toHaveBeenCalledTimes(10);
    });
    it("can finish a complete profile with just enough funds for one firm", async () => {
      const { id } = await plan({ ...base, accounts: 2, maxRunMicros: 1600 });
      const adapter = port();
      expect(await runPlan(id, userId, adapter, 6)).toEqual({ state: "finished", reviews: 1 });
      const p = await stored(id);
      expect(p.reason).toBe("budget");
      expect(p.runs[0]).toMatchObject({ companies: 1, matched: 1, reviews: 1 });
      expect(await researchSummary(admin, true)).toMatchObject({ spent: 1595, held: 0, agentSpent: 1595 });
    });
    it("checks the actor, project and suppression at reservation even after a valid quote", async () => {
      for (const change of ["pause", "project", "suppression", "role"]) {
        const { id, revision, projectId } = await plan(simple);
        const adapter = port();
        adapter.catalogDescribe.mockImplementationOnce(async (_, tool) => {
          if (change === "pause") await decide(agent, "pause", { id, revision });
          if (change === "project")
            await prisma.salesProject.update({ where: { id: projectId! }, data: { paused: true } });
          if (change === "suppression")
            await prisma.suppression.create({
              data: { userId, kind: "DOMAIN", value: "acme.test", reason: "manual" },
            });
          if (change === "role")
            await prisma.teamMember.updateMany({ where: { userId }, data: { role: "member" } });
          return { id: tool, callable: true, costMicros: 740 };
        });
        expect(["paused", "stale"]).toContain((await runPlan(id, userId, adapter)).state);
        expect(adapter.transport).not.toHaveBeenCalled();
        expect((await stored(id)).status).toBe("paused");
        await prisma.suppression.deleteMany({ where: { userId } });
      }
      expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(0);
    });
    it("stops old approvals after reactivation and keeps the workspace boundary", async () => {
      for (const flag of ["agentAccessEnabled", "agentMayBuy"]) {
        const { id } = await plan();
        await updateOutreachSettings(userId, { [flag]: false });
        await updateOutreachSettings(userId, { [flag]: true });
        expect(await stored(id)).toMatchObject({ status: "paused", reason: "authorization", revision: 2 });
        expect((await runPlan(id, userId, port())).state).toBe("skipped");
      }
      const { id } = await plan();
      await prisma.$transaction(async (tx) => {
        await lockMembership(tx, userId);
        expect(await withdrawSchedules(tx, userId, uid())).toBe(0);
        expect(await withdrawSchedules(tx, uid())).toBe(0);
        await withdrawWork(tx, userId, { person: userId });
      });
      expect(await stored(id)).toMatchObject({ status: "paused", reason: "authorization", revision: 2 });
      await decide(admin, "approve", approve(id, base, 2));
      await prisma.$transaction(async (tx) => {
        await lockMembership(tx, userId);
        await withdrawWork(tx, userId, "workspace");
      });
      expect(await stored(id)).toMatchObject({ status: "paused", revision: 4 });
    });
    it("reconciles a call that was in flight on pause, without repeating the dispatch", async () => {
      const { id, revision } = await plan(simple);
      const adapter = port(async (r) => {
        await decide(agent, "pause", { id, revision });
        await expect(decide(admin, "approve", approve(id, simple, revision + 1))).rejects.toMatchObject({
          status: 409,
        });
        return response(r);
      });
      expect(await runPlan(id, userId, adapter)).toEqual({ state: "stale" });
      const after = await stored(id);
      expect(after.runs[0].steps[0].request.state).toBe("settled");
      expect(after.runs[0]).toMatchObject({ reviews: 0, lease: null });
      await decide(admin, "approve", approve(id, simple, after.revision));
      expect(await runPlan(id, userId, adapter)).toEqual({ state: "finished", reviews: 1 });
      expect(adapter.transport).toHaveBeenCalledOnce();
    });
    it("refuses altered requests and out-of-band receipts", async () => {
      for (const alteration of [
        { arguments: { domain: "different.test" } },
        { maxCostMicros: 990 },
        { agentId: "agt_" + uid() },
      ]) {
        const { id } = await plan(simple);
        const adapter = port(undefined, (r) => ({ ...r, body: { ...(r.body as object), ...alteration } }));
        expect(await runPlan(id, userId, adapter)).toEqual({ state: "paused" });
        expect(adapter.transport).not.toHaveBeenCalled();
      }
      const { id } = await plan(simple);
      const fake = port();
      const fakeProvider = {
        ...fake,
        catalogCall: async () => ({
          result: { tool: "treg.companies.enrich", output: account() },
          receipt: { id: "rsr_" + uid(), costMicros: 700 },
          operationId: randomUUID(),
        }),
      };
      expect(await runPlan(id, userId, fakeProvider)).toEqual({ state: "paused" });
      expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(0);
    });
    it("holds missing answers and does not convert a manual charge correction into evidence", async () => {
      const { id } = await plan(simple);
      const adapter = port(async () => {
        throw new Error("timeout after dispatch");
      });
      expect(await runPlan(id, userId, adapter)).toEqual({ state: "paused" });
      const p = await stored(id);
      const r = p.runs[0].steps[0].request;
      expect(r.state).toBe("uncertain");
      expect(await researchSummary(admin, true)).toMatchObject({ held: 740, spent: 0, unresolved: 1 });
      await expect(decide(admin, "approve", approve(id, simple, p.revision))).rejects.toMatchObject({
        status: 409,
      });
      await reconcileResearch(admin, {
        id: r.id,
        costMicros: 700,
        confirmed: true,
        evidence: "approved-record",
      });
      await expect(decide(admin, "approve", approve(id, simple, p.revision))).rejects.toMatchObject({
        status: 409,
      });
      await decide(admin, "close", { id, revision: p.revision });
      expect(await runPlan(id, userId, adapter)).toEqual({ state: "skipped" });
      expect(adapter.transport).toHaveBeenCalledOnce();
      expect(await researchSummary(admin, true)).toMatchObject({ held: 0, spent: 700, unresolved: 0 });
    });
    it("does not exceed the workspace allowance across multiple plans and competing runs", async () => {
      await configureResearch(admin, {
        revision: 1,
        dailyMicros: 1500,
        agentDailyMicros: 1500,
        maxCallMicros: 1000,
      });
      const plans = await Promise.all(Array.from({ length: 5 }, () => plan(simple)));
      expect(await duePlans()).toHaveLength(1);
      const adapter = port();
      const out = await Promise.all(plans.map((p) => runPlan(p.id, userId, adapter)));
      expect(out.filter((s) => s.state === "finished")).toHaveLength(2);
      expect(out.filter((s) => s.state === "paused")).toHaveLength(3);
      expect(adapter.transport).toHaveBeenCalledTimes(2);
      expect(await researchSummary(admin, true)).toMatchObject({ spent: 1480, held: 0, agentSpent: 1480 });
    });
    it("never buys against an expired or changed scope", async () => {
      const { id } = await plan();
      const second = await plan();
      await prisma.salesResearchPlan.update({ where: { id }, data: { expiresAt: new Date(0) } });
      await prisma.salesResearchPlan.update({
        where: { id: second.id },
        data: { spec: { ...base, industry: "Aviation" } },
      });
      const adapter = port();
      for (const pid of [id, second.id])
        expect(await runPlan(pid, userId, adapter)).toEqual({ state: "paused" });
      expect(adapter.catalogDescribe).not.toHaveBeenCalled();
      expect(await stored(id)).toMatchObject({ reason: "expired" });
      await expect(decide(admin, "approve", approve(id, base, 2))).rejects.toMatchObject({ status: 409 });
    });
    it("uses stable pages, limits detail to a single run and fails closed on expired evidence", async () => {
      const { id } = await plan(simple);
      const { id: second } = await plan(simple);
      const first = await readPlans(agent, { take: 1, status: "active" });
      expect(first.items).toHaveLength(1);
      expect(first.items[0]).not.toHaveProperty("spec");
      const next = await readPlans(agent, { take: 1, before: first.next });
      expect(next.next).toBeNull();
      expect([first.items[0].id, next.items[0].id].sort()).toEqual([id, second].sort());
      for (const input of [
        { run: 1 },
        { take: 0 },
        { before: randomUUID() },
        { take: 2, id },
        { id, run: 1 },
        { id: randomUUID() },
      ])
        await expect(readPlans(agent, input)).rejects.toThrow();
      const adapter = port();
      await runPlan(id, userId, adapter, 1);
      const q = (await stored(id)).runs[0].steps[0];
      await prisma.salesResearchRequest.update({
        where: { id: q.requestId },
        data: { purgeAt: new Date(0) },
      });
      expect(await runPlan(id, userId, adapter)).toEqual({ state: "paused" });
      expect((await readPlans(admin, { id })).items[0]).toMatchObject({
        status: "paused",
        reason: "evidence",
        run: { receipts: [{ reviewUntil: null }] },
      });
      expect(adapter.transport).toHaveBeenCalledOnce();
    });
    it("requires fresh approval when an admin restores the research allowance", async () => {
      const { id } = await plan();
      await configureResearch(admin, { ...policy, revision: 1, agentDailyMicros: 0 });
      await configureResearch(admin, { ...policy, revision: 2 });
      expect((await readPlans(admin, { id })).items[0]).toMatchObject({
        reason: "authorization",
        status: "paused",
        calls: 0,
      });
      expect(await runPlan(id, userId, port())).toEqual({ state: "skipped" });
    });
    it("stops when an adapter raises a price, and checks the per-call cap before charging", async () => {
      const { id } = await plan(simple);
      const adapter = port();
      adapter.catalogDescribe.mockResolvedValue({
        id: "treg.companies.enrich",
        callable: true,
        costMicros: 1001,
      });
      expect(await runPlan(id, userId, adapter)).toEqual({ state: "paused" });
      expect(adapter.transport).not.toHaveBeenCalled();
      expect((await stored(id)).reason).toBe("budget");
    });
    it("counts delayed, paused and proposed work without disclosing plan text", async () => {
      const { id } = await plan();
      const { id: second } = await plan();
      await propose(agent, { ...base, key: uid() });
      await prisma.salesResearchPlan.update({
        where: { id },
        data: { nextRunAt: new Date(Date.now() - 16 * 60000) },
      });
      await prisma.salesResearchPlan.update({
        where: { id: second },
        data: { status: "paused", reason: "failed" },
      });
      const report = await operations(admin, {});
      expect(report.review).toMatchObject({ proposed: 1, scheduled: 1, delayed: 1, stopped: 1 });
      expect(JSON.stringify(report)).not.toContain(base.name);
    });
  },
);
