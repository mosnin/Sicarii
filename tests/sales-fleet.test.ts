import { describe, it, expect } from "vitest";
import { audience, liveResponse } from "@/lib/sales/live";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { prisma } from "@/lib/prisma";
import * as work from "@/lib/sales/work";
import { candidates, prospects } from "@/lib/sales/treg";
import { projection } from "@/lib/sales/graph";
import { observed } from "@/lib/admetos/observability";
import { vi } from "vitest";

const q = { mode: "enrich" as const, domain: "acme.test", fullName: "Alex Green", maxCostMicros: 1000 };
it("never attaches a same-name prospect from another company", () => {
  const raw = {
    result: {
      tool: "treg.people.enrich",
      output: {
        people: [
          { name: "Alex Green", company_domain: "other.test", email: "alex@other.test" },
          { name: "Alex Green", email: "alex@acme.test" },
          { name: "Alex Greens", company_domain: q.domain },
          { name: q.fullName, company_domain: q.domain, email: "alex@another.test" },
        ],
      },
    },
  };
  expect(candidates(raw, q)).toMatchObject({
    saved: false,
    people: [{ name: q.fullName, domain: q.domain }],
  });
  expect(candidates(raw, q).people[0]).not.toHaveProperty("email");
});
it("uses a fixed read-only Treg route, wallet ceiling and receipt", async () => {
  const catalogCall = vi.fn(async () => ({
    receipt: { id: "r", costMicros: 999 },
    result: { tool: "treg.people.enrich", output: { name: q.fullName, company_domain: q.domain } },
  }));
  const catalogDescribe = vi.fn(async () => ({ id: "treg.people.enrich", callable: true, costMicros: 999 }));
  const result = await prospects("local", q, { catalogCall, catalogDescribe });
  expect(result.people).toHaveLength(1);
  expect(catalogCall).toHaveBeenCalledWith("local", {
    tool: "treg.people.enrich",
    arguments: { full_name: q.fullName, domain: q.domain },
    maxCostMicros: 1000,
  });
  await expect(
    prospects("local", { ...q, maxCostMicros: 500 }, { catalogCall, catalogDescribe }),
  ).rejects.toThrow("ceiling");
  expect(catalogCall).toHaveBeenCalledTimes(1);
});
it("limits the remote graph to pseudonyms, revision and status", () => {
  const record = {
    taskId: "private task",
    revision: 2,
    state: "done",
    task: { projectId: "private project", project: { userId: "private workspace" } },
  };
  const item = projection(record);
  expect(JSON.stringify(item)).not.toContain("private");
  expect(item).toEqual(projection(record));
  expect(projection({ ...record, task: { ...record.task, project: { userId: "other" } } }).task).not.toBe(
    item.task,
  );
});
it("traces actions without sending any customer payload", async () => {
  const request = vi.fn(async (url: unknown, options: RequestInit) => {
    expect(url).toBe("https://collector.invalid/v1/traces");
    expect(options.method).toBe("POST");
    return new Response("");
  });
  vi.stubGlobal("fetch", request);
  vi.stubEnv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "https://collector.invalid/v1/traces");
  vi.stubEnv("OTEL_TRACES_SAMPLER_ARG", "1");
  try {
    await observed("scalar.sales.claim", async () => ({ customer: "never-emit" }));
    const body = String(request.mock.calls[0][1].body);
    expect(body).toContain("scalar.sales.claim");
    expect(body).not.toContain("never-emit");
    await observed(
      "scalar.sales.claim",
      async () => true,
      "00-" + "1".repeat(32) + "-" + "2".repeat(16) + "-00",
    );
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("isolated Postgres fleet", () => {
  it("invalidates exactly the workspace that committed a change", async () => {
    const url = process.env.POSTGRES_PRISMA_URL!;
    const tenant = crypto.randomUUID();
    const stop = new AbortController();
    const feed = liveResponse(tenant, url, stop.signal).body!.getReader();
    const decode = async () => new TextDecoder().decode((await feed.read()).value);
    try {
      expect(await decode()).toContain("data: refresh");
      await prisma.$executeRaw`SELECT pg_notify('scalar_sales_changed','other_tenant')`;
      const next = decode();
      expect(await Promise.race([next, new Promise((r) => setTimeout(() => r("quiet"), 450))])).toBe("quiet");
      await prisma.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(tenant)})`;
      expect(await next).toBe("data: refresh\n\n");
    } finally {
      stop.abort();
    }
  });
  it("binds a domain quote to one workspace and opens a paused, verified inbox", async () => {
    const mail = await import("@/lib/sales/domains");
    const { updateMailbox } = await import("@/lib/outreach/mailbox-operations");
    const key = crypto.randomUUID();
    const { id: userId } = await prisma.user.create({
      data: { clerkId: "sim-" + key, email: key + "@example.invalid", agentMailApiKey: "test" },
    });
    const issuer = "https://accounts.example.test";
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    await prisma.admetosWorkspace.create({
      data: { workspaceId: userId, orgId: "org_" + key.replaceAll("-", ""), issuer },
    });
    await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
    const admin = { userId, actor: "human:" + userId };
    const agent = { userId, actor: "mcp:admetos:agt_research" };
    const domain = "sender.example";
    vi.stubEnv("SCALAR_REGISTRAR_WORKSPACE", userId);
    vi.stubEnv("SCALAR_REGISTRAR_ACCOUNT", "fixture");
    vi.stubEnv("SCALAR_REGISTRAR_TOKEN", "fixture");
    vi.stubEnv("MAILBOX_SECRET_KEY", "f".repeat(64));
    let purchases = 0;
    let inboxes = 0;
    let clientId = "";
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (path.endsWith("/registrar/domain-check"))
        return Response.json({
          success: true,
          result: {
            domains: [
              {
                name: domain,
                registrable: true,
                tier: "standard",
                pricing: { currency: "USD", registration_cost: "8.25" },
              },
            ],
          },
        });
      if (path.endsWith("/registrar/registrations")) {
        purchases++;
        expect(JSON.parse(String(init.body))).toMatchObject({
          domain_name: domain,
          years: 1,
          auto_renew: false,
        });
        return Response.json(
          {
            success: true,
            result: {
              state: "succeeded",
              completed: true,
              context: {
                domain_name: domain,
                registration: {
                  domain_name: domain,
                  status: "active",
                  auto_renew: false,
                  expires_at: new Date(Date.now() + 31536000000).toISOString(),
                },
              },
            },
          },
          { status: 201 },
        );
      }
      const providerDomain = {
        domain,
        domain_id: domain,
        inbound_enabled: true,
        feedback_enabled: true,
        records: [{ name: domain, value: "mx.example.test", type: "MX", status: "VALID" }],
      };
      if (path.endsWith("/domains")) return Response.json({ ...providerDomain, status: "PENDING" });
      if (path.endsWith("/domains/" + domain) || path.endsWith("/verify"))
        return Response.json({ ...providerDomain, status: "VERIFIED" });
      if (path.endsWith("/inboxes")) {
        inboxes++;
        clientId = JSON.parse(String(init.body)).client_id;
        return Response.json({ inbox_id: "alice@" + domain, client_id: clientId });
      }
      if (decodeURIComponent(path).endsWith("/inboxes/alice@" + domain))
        return Response.json({ inbox_id: "alice@" + domain, client_id: clientId });
      throw new Error("Unexpected provider call");
    });
    try {
      const { id } = await mail.requestDomain(agent, { domain, username: "alice" });
      await expect(mail.quote({ ...admin, userId: key }, id)).rejects.toThrow("not found");
      await expect(mail.buy(admin, { id, domain, cents: 100 })).rejects.toThrow("changed");
      expect(purchases).toBe(0);
      const order = { id, ...(await mail.quote(admin, id)) };
      await Promise.allSettled([mail.buy(admin, order), mail.buy(admin, order)]);
      expect(purchases).toBe(1);
      expect(await mail.approveMailbox(admin, id)).toMatchObject({ state: "dns" });
      await expect(mail.provision(agent, id)).rejects.toThrow("verify DNS");
      expect(inboxes).toBe(0);
      expect(await mail.approveMailbox(admin, id)).toMatchObject({ state: "approved" });
      expect(await mail.provision(agent, id)).toMatchObject({ state: "connected", status: "PAUSED" });
      await mail.provision(agent, id);
      expect(inboxes).toBe(1);
      const box = await prisma.mailbox.findFirstOrThrow({ where: { userId } });
      expect(box.warmupStartedAt).toBeNull();
      expect(box.credentials.startsWith("v1:")).toBe(true);
      await updateMailbox(
        { account: { id: userId }, actor: { id: userId }, workspaceRole: "admin" },
        box.id,
        { status: "ACTIVE" },
      );
      const active = await prisma.mailbox.findUniqueOrThrow({ where: { id: box.id } });
      expect(active.warmupStartedAt).toBeInstanceOf(Date);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await prisma.user.delete({ where: { id: userId } });
    }
  });
  it("shares the last sending slot across concurrent claims and holds ambiguous sends", async () => {
    const {stamp}=await import("@/lib/outreach/review-proof");
    const { claimRow, reserveSend } = await import("@/lib/outreach/sender");
    const key = crypto.randomUUID();
    const { id: userId } = await prisma.user.create({
      data: { clerkId: "sim-" + key, email: key + "@example.invalid" },
    });
    try {
      const now = new Date();
      const issuer="https://accounts.example.test";
      vi.stubEnv("ADMETOS_ISSUER",issuer);
      await prisma.admetosWorkspace.create({data:{issuer,workspaceId:userId,orgId:"org_"+key}});
      await prisma.teamMember.create({data:{workspaceId:userId,userId,role:"admin"}});
      const settings=await prisma.outreachSettings.create({ data: { userId, maxDailySends: 1,postalAddress:"1 Test Street",sendWindowStart:0,sendWindowEnd:24,sendWindowDays:[0,1,2,3,4,5,6] } });
      const box = await prisma.mailbox.create({
        data: {
          userId,
          email: "test@example.invalid",
          provider: "AGENTMAIL",
          credentials: "fixture",
          dailyCap: 2,
        },
      });
      const toAddr="recipient@example.invalid";
      const { id: contactId } = await prisma.contact.create({ data: { userId,email:toAddr,emailStatus:"verified",location:"New York, United States" } });
      const rows = await Promise.all(
        Array.from({ length: 20 }, async () =>{
          const draft=await prisma.outboundEmail.create({
            data: {
              userId,
              contactId,
              kind: "COLD",
              toAddr,approvedAt:now,approvedBy:userId,reviewRevision:1,
              subject: key,
              body: "Test",
              status: "APPROVED",
            },
          });
          return prisma.outboundEmail.update({where:{id:draft.id},data:{approvalStamp:stamp(draft,settings,userId,now,1)}});
        }),
      );
      const claims = await Promise.all(rows.map((row) => claimRow(userId, row.id, now)));
      expect(claims.every(Boolean)).toBe(true);
      const race = (pending: typeof rows) =>
        Promise.all(pending.map((row) => reserveSend(userId, row, box.id, now)));
      // Even an approved cold row cannot use the AgentMail channel.
      expect((await race(rows)).some(Boolean)).toBe(false);
      await prisma.mailbox.update({ where: { id: box.id }, data: { provider: "SMTP" } });
      // No cold delivery can run until its sender finishes a recent read.
      expect((await race(rows)).some(Boolean)).toBe(false);
      await prisma.mailbox.update({ where: { id: box.id }, data: { lastSyncedAt: now } });
      const wins = await race(rows);
      expect(wins.filter(Boolean)).toHaveLength(1);
      const winner = rows[wins.indexOf(true)];
      await prisma.outboundEmail.update({ where: { id: winner.id }, data: { status: "MAYBE_SENT" } });
      const rest = rows.filter((row) => row.id !== winner.id);
      expect((await race(rest)).filter(Boolean)).toHaveLength(0);
      await prisma.outreachSettings.update({ where: { userId }, data: { maxDailySends: 20 } });
      expect((await race(rest)).filter(Boolean)).toHaveLength(1);
      await prisma.outreachSettings.update({ where: { userId }, data: { sendingPaused: true } });
      expect(await reserveSend(userId, rest[0], box.id, now)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      await prisma.user.delete({ where: { id: userId } });
    }
  }, 30000);
  it("serializes revocation with in-flight work and holds only matching leases", async () => {
    const { applyMemberEvent, ACCOUNTS_AGENT_REVOKED, ACCOUNTS_INSTALLATION_REMOVED } =
      await import("@/lib/admetos/members");
    const key = crypto.randomUUID();
    const user = await prisma.user.create({
      data: { clerkId: "sim-" + key, email: key + "@example.invalid" },
    });
    const userId = user.id;
    const issuer = "https://accounts.test";
    const orgId = "org_" + key;
    const agentId = "agt_synthetic_1234";
    const agent = { userId, actor: "mcp:admetos:" + agentId };
    const other = { userId, actor: "mcp:admetos:agt_other_123456" };
    const revoke = (type: string, data: Record<string, string>) =>
      applyMemberEvent(
        prisma,
        issuer,
        {
          id: crypto.randomUUID(),
          orgid: orgId,
          type,
          source: "adm://accounts",
          data: { org: orgId, ...data },
        },
        userId,
      );
    try {
      await prisma.admetosWorkspace.create({ data: { workspaceId: userId, orgId, issuer } });
      const projectId = (await work.createProject(agent, { name: "Subscription test", key, slots: 12 })).id;
      const tasks = Array.from({ length: 16 }, (_, i) => ({
        key: String(i),
        kind: "research" as const,
        title: "Synthetic " + i,
      }));
      await work.addTasks(agent, { projectId, tasks });
      const [lease] = (await work.claimTasks(agent, { projectId, count: 1 })).tasks;
      const [unrelated] = (await work.claimTasks(other, { projectId, count: 1 })).tasks;
      const racers = Array.from({ length: 15 }, () => work.claimTasks(agent, { projectId, count: 1 }));
      const [event] = await Promise.all([
        revoke(ACCOUNTS_AGENT_REVOKED, { agentId }),
        Promise.allSettled(racers),
      ]);
      expect(event.status).toBe("applied");
      const live = await prisma.salesTask.findMany({ where: { projectId, state: "leased" } });
      expect(live.map((t) => t.id)).toEqual([unrelated.id]);
      const held = await prisma.salesTask.findMany({
        where: { projectId, state: "held" },
        include: { receipts: { orderBy: { revision: "desc" }, take: 1 } },
      });
      expect(held.length).toBeGreaterThan(0);
      for (const t of held) {
        expect(t.owner).toBe(agent.actor);
        expect(t.leaseUntil).toBeNull();
        expect(t.receipts[0]).toMatchObject({ actor: "system:admetos", state: "held", revision: t.revision });
      }
      await expect(
        work.finishTask(agent, {
          projectId,
          taskId: lease.id,
          revision: lease.revision,
          state: "done",
          result: "Late",
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(work.claimTasks(agent, { projectId, count: 1 })).rejects.toMatchObject({ status: 403 });
      expect((await revoke(ACCOUNTS_INSTALLATION_REMOVED, { appId: "scalar" })).status).toBe("applied");
      expect(await prisma.salesTask.count({ where: { projectId, state: "leased" } })).toBe(0);
      await expect(work.claimTasks(other, { projectId, count: 1 })).rejects.toMatchObject({ status: 403 });
    } finally {
      await prisma.admetosAgentBlock.deleteMany({ where: { workspaceId: userId } });
      await prisma.admetosInboundEvent.deleteMany({ where: { orgId } });
      await prisma.user.delete({ where: { id: userId } });
    }
  }, 30000);
  it("bounds concurrent claims, fences old revisions and holds side effects", async () => {
    const key = crypto.randomUUID();
    const user = await prisma.user.create({ data: { clerkId: "sim-" + key, email: "sim@example.invalid" } });
    const admin = { userId: user.id, actor: "human" };
    try {
      const reads = await Promise.all(Array.from({ length: 24 }, () => getOutreachSettings(user.id)));
      expect(new Set(reads.map((r) => r.id)).size).toBe(1);
      expect(new Set(reads.map((r) => r.updatedAt.getTime())).size).toBe(1);
      expect(reads.every((r) => +r.createdAt === +r.updatedAt)).toBe(true);
      const project = await work.createProject(admin, { name: "Test", key, slots: 12 });
      const projectId = project.id;
      const tasks = Array.from({ length: 100 }, (_, i) => ({
        kind: "research" as const,
        title: "Synthetic account " + i,
        key: String(i),
      }));
      const batches = await Promise.all(
        Array.from({ length: 4 }, () => work.addTasks(admin, { projectId, tasks })),
      );
      expect(batches.reduce((n, x) => n + x.added, 0)).toBe(100);
      const fleet = Array.from({ length: 48 }, (_, i) => ({ userId: user.id, actor: "agent:" + i }));
      const got = await Promise.all(
        fleet.map(async (c) => ({ c, t: (await work.claimTasks(c, { projectId, count: 1 })).tasks[0] })),
      );
      const claims = got.filter((x) => x.t);
      expect(claims).toHaveLength(12);
      expect(new Set(claims.map((x) => x.t.id)).size).toBe(12);
      const { t, c } = claims[0];
      const done = {
        projectId,
        taskId: t.id,
        revision: t.revision,
        state: "done" as const,
        result: "Evidence 1",
      };
      await expect(work.finishTask(admin, done)).rejects.toThrow("Lease");
      await expect(work.claimTasks({ ...c, userId: key }, { projectId, count: 2 })).rejects.toThrow(
        "not found",
      );
      await work.configure(admin, { projectId, slots: 12, paused: true });
      const blocked = await Promise.allSettled(
        Array.from({ length: 129 }, () => work.claimTasks(admin, { projectId, count: 1 })),
      );
      expect(
        blocked.filter((v) => v.status === "rejected" && v.reason.message === "Project paused."),
      ).toHaveLength(128);
      expect(blocked.at(-1)).toMatchObject({ status: "rejected", reason: { status: 429 } });
      await work.finishTask(c, done);
      await work.finishTask(c, done);
      await work.configure(admin, { projectId, slots: 12, paused: false });
      await prisma.salesTask.updateMany({
        where: { projectId, state: "leased" },
        data: { leaseUntil: new Date(0) },
      });
      const held = await work.readWork(admin, { projectId, state: "held" });
      expect(held.counts).toMatchObject({ leased: 0, held: 11 });
      expect(held.tasks).toHaveLength(11);
      expect(held.tasks?.every((row) => row.state === "held" && !row.mine && !row.leaseUntil)).toBe(true);
      expect((await work.readWork(admin, { projectId, state: "leased" })).tasks).toHaveLength(0);
      const next = await work.claimTasks(admin, { projectId, count: 20 });
      expect(next.expired).toBe(11);
      expect(next.tasks).toHaveLength(12);
      expect(next.tasks.every((t) => t.attempts === 1)).toBe(true);
      const stale = claims[1];
      await expect(work.finishTask(stale.c, { ...done, taskId: stale.t.id })).rejects.toThrow("Lease");
      await work.returnTask(admin, { projectId, taskId: stale.t.id, revision: stale.t.revision + 1 });
      const total = await prisma.salesReceipt.count({ where: { task: { projectId } } });
      expect(total).toBe(137);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  }, 30000);
});
