import { randomUUID, randomBytes } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import type { ResearchAnswer, ResearchRequest } from "@/lib/admetos/research";
import { applyResearch, executeResearch } from "@/lib/sales/research-job";
import { checkSpec, type Check, type ResearchJob } from "@/lib/sales/research-spec";
import { runPaid } from "@/lib/sales/research-execution";
import { configureResearch, researchSummary } from "@/lib/sales/research-ledger";
import { review } from "@/lib/sales/research-review";
import { withdrawWork, lockMembership } from "@/lib/sales/authority";
import * as work from "@/lib/sales/work";

const uid = () => randomUUID().replaceAll("-", "");
const receipt = () => "rsr_" + uid();
const domain = "acme.test";
const company: Check = { mode: "company", domain, maxCostMicros: 1000 };
const people: Check = { mode: "people", domain, maxCostMicros: 1000, title: "Director", limit: 3 };
const issuer = "https://accounts.example.test";
const fields = { domain, name: "Acme", industry: "Robotics" };
const output = (tool: string, raw: unknown = fields, costMicros = 700): ResearchAnswer => ({
  ok: true,
  value: {
    result: { tool, output: { output: raw, raw: { internal: "do not keep" } } },
    receipt: { id: receipt(), costMicros },
  },
});
const match = (name: string) => ({
  full_name: name,
  job_title: "Director",
  company_domain: domain,
  work_email: name.split(" ")[0].toLowerCase() + "@" + domain,
});
const accountTool = "treg.companies.enrich";
const policy = { revision: 0, dailyMicros: 25000, agentDailyMicros: 12000, maxCallMicros: 2000 };
const baseTask = { key: "inspect", title: "Review the account", kind: "research" as const };
describe("research requirements", () => {
  it("requires the right fields for a paid check", () => {
    expect(checkSpec({ ...people, domain: " ACME.TEST " })).toEqual(people);
    for (const value of [
      { ...company, title: "Founder" },
      { ...company, limit: 2 },
      { ...people, limit: undefined },
      { ...people, limit: 21 },
      { ...people, title: "Director\nsend" },
      { ...company, maxCostMicros: 0 },
      { ...company, domain: "http://acme.test" },
      { ...company, maxCostMicros: 250001 },
      { ...people, body: "extra" },
    ])
      expect(() => checkSpec(value)).toThrow();
  });
});

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "task and paid lookup in disposable PostgreSQL",
  () => {
    let userId: string, orgId: string, admin: work.Caller, agent: work.Caller, projectId: string;
    const body = (check: Check, key = baseTask.key) => ({ projectId, tasks: [{ ...baseTask, key, check }] });
    const start = async (check = company, owner = agent, key = baseTask.key): Promise<ResearchJob> => {
      await work.addTasks(admin, body(check, key));
      const entry = (await work.readWork(admin, { projectId })).tasks!.find((t) => t.requestKey === key)!;
      const claim = await work.claimTasks(owner, { projectId, count: 1, taskId: entry.id });
      const task = claim.tasks[0];
      expect(task.check).toEqual(check);
      return { projectId, taskId: task.id, revision: task.revision, check };
    };
    const provider = (
      request: (r: ResearchRequest) => Promise<ResearchAnswer> = async () => output(accountTool),
      build: (r: ResearchRequest) => ResearchRequest = (r) => r,
    ) => {
      const transport = vi.fn(request);
      const catalogDescribe = vi.fn(async (_: string, id: string) => ({
        id,
        kind: "routed",
        method: "POST",
        callable: true,
        costMicros: 740,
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
          const { requestKey, ...payload } = q;
          return runPaid(
            userId,
            orgId,
            build({
              method: "POST",
              path: "/v1/catalog/call",
              body: { ...payload, agentId: agent.actor.slice("mcp:admetos:".length) },
            }),
            requestKey,
            transport,
          );
        },
      );
      return { transport, catalogDescribe, catalogCall };
    };
    const overview = (job: ResearchJob) => work.detail(admin, { projectId, taskId: job.taskId });
    const completed = (job: ResearchJob) => ({
      projectId,
      taskId: job.taskId,
      revision: job.revision,
      state: "done" as const,
      result: "I have a receipt",
    });
    beforeEach(async () => {
      vi.stubEnv("ADMETOS_ISSUER", issuer);
      vi.stubEnv("SCALAR_RESEARCH_CACHE_KEY", randomBytes(32).toString("base64"));
      orgId = "org_" + uid();
      userId = (
        await prisma.user.create({ data: { clerkId: "test-" + uid(), email: uid() + "@example.test" } })
      ).id;
      await prisma.admetosWorkspace.create({ data: { workspaceId: userId, orgId, issuer } });
      await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
      admin = { userId, actor: "human:" + userId };
      agent = { userId, actor: "mcp:admetos:agt_" + uid() };
      await configureResearch(admin, policy);
      projectId = (await work.createProject(admin, { name: "Evidence", key: uid(), slots: 16 })).id;
    });
    afterEach(async () => {
      vi.unstubAllEnvs();
      await prisma.suppression.deleteMany({ where: { userId } });
      await prisma.user.delete({ where: { id: userId } });
    });
    it("makes the target immutable and rejects unverified text including a mixed report", async () => {
      const job = await start();
      await expect(work.addTasks(admin, body(company))).resolves.toMatchObject({ duplicates: 1 });
      for (const check of [
        { ...company, maxCostMicros: 1001 },
        { ...company, domain: "example.test" },
        people,
      ])
        await expect(work.addTasks(admin, body(check))).rejects.toMatchObject({ status: 409 });
      await expect(
        work.addTasks(admin, {
          projectId,
          tasks: [{ ...baseTask, key: "bad", kind: "draft", check: people }],
        }),
      ).rejects.toThrow(/research task/);
      await work.addTasks(admin, { projectId, tasks: [{ ...baseTask, key: "plain" }] });
      const plain = (await work.claimTasks(agent, { projectId, count: 1 })).tasks[0];
      await expect(work.finishTask(agent, completed(job))).rejects.toMatchObject({ status: 409 });
      const { taskId, revision, state, result } = completed(job);
      await expect(
        work.reportTasks(agent, {
          projectId,
          results: [
            { taskId: plain.id, revision: plain.revision, state, result },
            { taskId, revision, state, result },
          ],
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect((await work.readWork(agent, { projectId })).counts).toMatchObject({ leased: 2 });
      expect(await researchSummary(admin, true)).toMatchObject({ held: 0, spent: 0 });
    });
    it("reserves once, handles a lost client response, unlocks once and keeps CRM separate", async () => {
      const job = await start();
      await work.addTasks(admin, {
        projectId,
        tasks: [{ key: "child", kind: "review", title: "Check receipts", dependsOn: ["inspect"] }],
      });
      const port = provider();
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, () => executeResearch(agent, job, port)),
      );
      expect(port.transport).toHaveBeenCalledTimes(1);
      expect(results.filter((r) => r.status === "fulfilled" && !r.value.replayed)).toHaveLength(1);
      for (const result of results)
        if (result.status === "rejected") expect(result.reason).toMatchObject({ status: 409 });
      const final = await executeResearch(agent, job, port);
      expect(final).toMatchObject({
        state: "done",
        revision: job.revision + 1,
        unlocked: 0,
        replayed: true,
        costMicros: 700,
      });
      expect(JSON.stringify(final)).not.toMatch(/Acme|acme.test|do not keep/);
      expect(await review(admin, final.operationId)).toMatchObject({ companies: [fields] });
      expect((await overview(job)).research).toMatchObject({
        revision: job.revision,
        operationId: final.operationId,
        state: "settled",
      });
      expect((await work.detail(agent, { projectId, taskId: job.taskId })).research).not.toHaveProperty(
        "operationId",
      );
      expect(await work.readWork(admin, { projectId })).toMatchObject({ counts: { done: 1, ready: 1 } });
      expect(await prisma.salesReceipt.count({ where: { taskId: job.taskId, action: "run_research" } })).toBe(
        1,
      );
      expect(await prisma.contact.count({ where: { userId } })).toBe(0);
      expect(await prisma.entity.count({ where: { userId } })).toBe(0);
      expect(await researchSummary(admin, true)).toMatchObject({ held: 0, spent: 700, agentSpent: 700 });
    });
    it("derives named people from current unsuppressed evidence and drops ambiguous names", async () => {
      const job = await start(people);
      await prisma.suppression.create({
        data: { userId, kind: "EMAIL", value: "jordan@acme.test", reason: "manual" },
      });
      const port = provider(async () =>
        output("treg.people.search", {
          people: [match("Alex Green"), match("Jordan Green"), match("Other")],
        }),
      );
      const done = await executeResearch(agent, job, port);
      expect(done).toMatchObject({ state: "done", summary: expect.stringContaining("1 named person") });
      expect(port.transport.mock.calls[0][0].body).toMatchObject({
        arguments: { company_domain: domain, limit: 3, title: "Director" },
      });
      expect(JSON.stringify(done)).not.toMatch(/Alex|Jordan|@acme/);
      expect(await review(admin, done.operationId)).toMatchObject({
        unavailable: [{ position: 1, reason: "Suppressed" }],
      });
    });

    it.each(["org", "actor", "check", "revision", "paused", "allowance", "cache", "suppression", "quote"])(
      "blocks %s before a paid provider call",
      async (cause) => {
        const job = await start();
        const port = provider();
        let who = agent;
        if (cause === "org") who = { userId: randomUUID(), actor: agent.actor };
        if (cause === "actor") who = { userId, actor: "mcp:admetos:agt_" + uid() };
        if (cause === "check") job.check = { ...company, domain: "other.test" };
        if (cause === "revision") job.revision++;
        if (cause === "paused") await work.configure(admin, { projectId, paused: true, slots: 8 });
        if (cause === "allowance")
          await configureResearch(admin, { ...policy, revision: 1, agentDailyMicros: 999 });
        if (cause === "cache") vi.stubEnv("SCALAR_RESEARCH_CACHE_KEY", "");
        if (cause === "suppression")
          await prisma.suppression.create({
            data: { userId, kind: "DOMAIN", value: domain, reason: "manual" },
          });
        if (cause === "quote")
          port.catalogDescribe.mockResolvedValue({
            id: accountTool,
            kind: "routed",
            method: "POST",
            callable: true,
            costMicros: 1001,
          });
        await expect(executeResearch(who, job, port)).rejects.toThrow();
        expect(port.transport).not.toHaveBeenCalled();
        expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(0);
      },
    );
    it.each(["domain", "limit", "agent", "fields", "path", "title"])(
      "stops a changed %s in the paid adapter before reserving funds",
      async (change) => {
        const job = await start(people);
        const port = provider(undefined, (r) => {
          const body = r.body as { agentId?: string; arguments: Record<string, unknown> };
          if (change === "domain") body.arguments.company_domain = "other.test";
          if (change === "limit") body.arguments.limit = 4;
          if (change === "agent") delete body.agentId;
          if (change === "fields") body.arguments.include_phone = true;
          if (change === "path") r.path = "/v1/catalog/call?more=1";
          if (change === "title") delete body.arguments.title;
          return r;
        });
        await expect(executeResearch(agent, job, port)).rejects.toThrow(/request changed/);
        expect(port.transport).not.toHaveBeenCalled();
        expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(0);
      },
    );
    it("routes mixed work by eligibility and keeps request keys bound to the filter", async () => {
      await work.addTasks(admin, {
        projectId,
        tasks: [
          { ...baseTask, key: "check", check: company },
          { ...baseTask, key: "plain" },
        ],
      });
      const select = { projectId, count: 2, requestKey: "manual", checks: "skip" as const };
      const manual = await work.claimTasks(agent, select);
      expect(manual.tasks.map((t) => t.requestKey)).toEqual(["plain"]);
      await expect(work.claimTasks(agent, { ...select, checks: "only" })).rejects.toMatchObject({
        status: 409,
      });
      const verified = await work.claimTasks(agent, { ...select, requestKey: "treg", checks: "only" });
      expect(verified.tasks.map((t) => t.requestKey)).toEqual(["check"]);
      expect((await work.claimTasks(agent, select)).tasks).toEqual(manual.tasks);
    });
    it("omits checks after a role downgrade, including on replay", async () => {
      await work.addTasks(admin, {
        projectId,
        tasks: [
          { ...baseTask, key: "check", check: company },
          { ...baseTask, key: "plain" },
          { ...baseTask, key: "next", check: people },
        ],
      });
      const batch = { projectId, count: 2, requestKey: "member" };
      expect((await work.claimTasks(admin, batch)).tasks).toHaveLength(2);
      await prisma.teamMember.update({
        where: { workspaceId_userId: { workspaceId: userId, userId } },
        data: { role: "member" },
      });
      const replay = await work.claimTasks(admin, batch);
      expect(replay.tasks.map((t) => t.requestKey)).toEqual(["plain"]);
      expect(replay.stale).toBe(1);
      expect((await work.claimTasks(admin, { projectId, count: 1 })).tasks).toHaveLength(0);
      expect(
        (await work.claimTasks({ userId, actor: "internal:" + userId }, { projectId, count: 1 })).tasks,
      ).toHaveLength(0);
    });
    it("skips verified work for project-only keys and refuses a changed scope on an existing lease", async () => {
      const key = await prisma.apiKey.create({
        data: {
          userId,
          name: "project",
          prefix: "test",
          last4: "0000",
          hashedKey: uid(),
          accessProfile: "worker",
          projectId,
          expiresAt: new Date(Date.now() + 600000),
        },
      });
      const actor = { userId, actor: "mcp:" + key.id };
      await work.addTasks(admin, body(company));
      const ready = (await work.readWork(admin, { projectId })).tasks![0];
      expect((await work.claimTasks(actor, { projectId, count: 1, taskId: ready.id })).tasks).toHaveLength(0);
      await work.addTasks(admin, { projectId, tasks: [{ ...baseTask, key: "plain" }] });
      const take = await work.claimTasks(actor, { projectId, count: 2 });
      expect(take.tasks.map((t) => t.requestKey)).toEqual(["plain"]);
      await prisma.apiKey.update({
        where: { id: key.id },
        data: { accessProfile: "workspace", projectId: null },
      });
      const job = await start(company, actor);
      await prisma.apiKey.update({ where: { id: key.id }, data: { accessProfile: "worker", projectId } });
      const port = provider();
      await expect(executeResearch(actor, job, port)).rejects.toMatchObject({ status: 403 });
      expect(port.catalogDescribe).not.toHaveBeenCalled();
    });
    it("rechecks the assistant operator's live role, even if the turn started as an admin", async () => {
      const actor = { userId, actor: "internal:" + userId };
      const job = await start(company, actor);
      await prisma.teamMember.update({
        where: { workspaceId_userId: { workspaceId: userId, userId } },
        data: { role: "member" },
      });
      const port = provider();
      await expect(executeResearch(actor, job, port)).rejects.toMatchObject({ status: 403 });
      expect(port.catalogDescribe).not.toHaveBeenCalled();
    });
    it("revalidates a lease and project at reservation after a slow quote", async () => {
      const job = await start();
      const port = provider();
      port.catalogDescribe.mockImplementationOnce(async (_, id) => {
        await work.configure(admin, { projectId, paused: true, slots: 4 });
        return { id, kind: "routed", method: "POST", callable: true, costMicros: 740 };
      });
      await expect(executeResearch(agent, job, port)).rejects.toMatchObject({ status: 409 });
      expect(port.transport).not.toHaveBeenCalled();
      expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(0);
    });
    it.each(["timeout", "wrong-tool", "overrun", "empty", "suppressed"])(
      "holds %s and never unlocks or double charges",
      async (cause) => {
        const job = await start();
        await work.addTasks(admin, {
          projectId,
          tasks: [{ key: "wait", kind: "draft", title: "Draft", dependsOn: ["inspect"] }],
        });
        const port = provider(async () => {
          if (cause === "timeout") throw new Error("lost");
          if (cause === "wrong-tool") return output("treg.people.search");
          if (cause === "overrun") return output(accountTool, fields, 1001);
          if (cause === "empty") return output(accountTool, { domain: "other.test", name: "Other" });
          await prisma.suppression.create({
            data: { userId, kind: "DOMAIN", value: domain, reason: "manual" },
          });
          return output(accountTool);
        });
        expect(await executeResearch(agent, job, port)).toMatchObject({ state: "held", unlocked: 0 });
        expect(await executeResearch(agent, job, port)).toMatchObject({ state: "held", replayed: true });
        const hold = (await overview(job)).task;
        expect(await work.readWork(admin, { projectId })).toMatchObject({ counts: { waiting: 1, held: 1 } });
        await expect(
          work.returnTask(admin, {
            projectId,
            taskId: job.taskId,
            revision: hold.revision,
            evidence: "checked",
          }),
        ).rejects.toMatchObject({ status: 409 });
        await expect(applyResearch(admin, { ...job, heldRevision: hold.revision })).rejects.toMatchObject({
          status: 409,
        });
        expect(port.transport).toHaveBeenCalledTimes(1);
      },
    );
    it("requires admin evidence to requeue a provably free refusal", async () => {
      const job = await start();
      const port = provider(async () => ({
        ok: false,
        status: 402,
        code: "insufficient_funds",
        message: "refused",
      }));
      const refused = await executeResearch(agent, job, port);
      expect(refused).toMatchObject({ state: "held", unlocked: 0 });
      const target = { projectId, taskId: job.taskId, revision: refused.revision };
      await expect(work.returnTask(admin, target)).rejects.toMatchObject({ status: 409 });
      await work.returnTask(admin, { ...target, evidence: "No charge confirmed" });
      const lease = await work.claimTasks(agent, { projectId, count: 1 });
      const next = await executeResearch(agent, { ...job, revision: lease.tasks[0].revision }, provider());
      expect(next).toMatchObject({ state: "done", costMicros: 700 });
      expect(await researchSummary(admin, true)).toMatchObject({ spent: 700, held: 0, agentSpent: 700 });
    });
    it("settles the wallet after revocation but accepts the receipt only from an active admin", async () => {
      const job = await start();
      const agentId = agent.actor.slice("mcp:admetos:".length);
      const port = provider(async () => {
        await prisma.$transaction(async (tx) => {
          await lockMembership(tx, userId);
          await tx.admetosAgentBlock.create({ data: { workspaceId: userId, agentId, reason: "revoked" } });
          await withdrawWork(tx, userId, { agent: agentId });
        });
        return output(accountTool);
      });
      try {
        await expect(executeResearch(agent, job, port)).rejects.toMatchObject({ status: 403 });
        expect(await researchSummary(admin, true)).toMatchObject({ spent: 700, held: 0 });
        const status = await overview(job);
        expect(status.task.state).toBe("held");
        const recover = { ...job, heldRevision: status.task.revision };
        await expect(applyResearch(agent, recover)).rejects.toMatchObject({ status: 403 });
        await expect(applyResearch(admin, recover)).resolves.toMatchObject({
          state: "done",
          replayed: false,
        });
        await expect(applyResearch(admin, recover)).resolves.toMatchObject({ state: "done", replayed: true });
        expect(port.transport).toHaveBeenCalledTimes(1);
      } finally {
        await prisma.admetosAgentBlock.deleteMany({ where: { workspaceId: userId } });
      }
    });
  },
);
