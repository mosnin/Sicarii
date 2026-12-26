import { describe, expect, it } from "vitest";
import * as work from "@/lib/sales/work";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";

async function isolated(fn: (admin: work.Caller, projectId: string) => Promise<void>) {
  const key = crypto.randomUUID();
  const { id: userId } = await prisma.user.create({
    data: { clerkId: "synthetic-" + key, email: key + "@example.invalid" },
  });
  try {
    const admin = { userId, actor: "human:" + userId };
    const project = await work.createProject(admin, { name: "Synthetic brief", key, slots: 8 });
    await fn(admin, project.id);
  } finally {
    await prisma.user.delete({ where: { id: userId } });
  }
}
const task = (key: string, dependsOn: string[] = [], kind: (typeof work.kinds)[number] = "research") => ({
  key,
  dependsOn,
  title: "Synthetic " + key,
  kind,
  estimateSeconds: 20,
});
const completion = (t: { id: string; revision: number }) => ({
  taskId: t.id,
  revision: t.revision,
  state: "done" as const,
  result: "verified:demo",
});
describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("project graph and fenced dispatch", () => {
  it("keeps intake order, paginates across live states, and preserves ID scans", () =>
    isolated(async (c, projectId) => {
      const ready = Array.from({ length: 63 }, (_, i) => task("ready" + i));
      const later = Array.from({ length: 41 }, (_, i) => task("wait" + i, ["ready43"], "draft"));
      await work.addTasks(c, { projectId, tasks: [...later, ...ready.slice(0, 44)] });
      await work.addTasks(c, { projectId, tasks: [ready[43], ...ready.slice(44)] });
      const leased = (await work.claimTasks(c, { projectId, count: 4 })).tasks;
      expect(leased.map((t) => t.requestKey)).toEqual(ready.slice(0, 4).map((t) => t.key));
      await work.reportTasks(c, {
        projectId,
        results: [completion(leased[0]), { ...completion(leased[1]), state: "held" }],
      });
      await prisma.salesTask.update({ where: { id: leased[2].id }, data: { leaseUntil: new Date(0) } });
      const scan = async (opts: Omit<Parameters<typeof work.readWork>[1], "projectId" | "cursor">) => {
        let cursor: string | undefined;
        const items: { id: string; requestKey: string; state: string }[] = [];
        do {
          const page = await work.readWork(c, work.query.parse({ projectId, ...opts, cursor }));
          expect(page.tasks?.length).toBeLessThanOrEqual(30);
          items.push(...page.tasks!);
          cursor = page.next ?? undefined;
          expect(items.length).toBeLessThanOrEqual(104);
        } while (cursor);
        return items;
      };
      const action = { order: "action" } as const;
      const items = await scan(action);
      expect(items.map((t) => t.requestKey)).toEqual(
        [...ready.slice(4), ready[1], ready[2], ready[3], ...later, ready[0]].map((t) => t.key),
      );
      expect(items.slice(59, 63).map((t) => t.state)).toEqual(["held", "held", "leased", "waiting"]);
      expect((await scan({ ...action, owner: "me" })).map((t) => t.requestKey)).toEqual([
        "ready1",
        "ready2",
        "ready3",
        "ready0",
      ]);
      expect(
        (await scan({ ...action, q: "WAIT", state: "waiting", kind: "draft" })).map((t) => t.requestKey),
      ).toEqual(later.map((t) => t.key));
      expect((await scan({})).map((t) => t.id)).toEqual(items.map((t) => t.id).sort());
      const first = await work.readWork(c, { projectId, ...action });
      const cursor = first.next!;
      expect(cursor).toMatch(/^a1\.0\./);
      expect(first.tasks?.[0]).not.toHaveProperty("ordinal");
      expect(() => work.readWork(c, { projectId, cursor })).toThrow("Invalid page");
      expect(() => work.readWork(c, { projectId, cursor, ...action, state: "waiting" })).toThrow(
        "Start a new page",
      );
      expect(() => work.readWork(c, { projectId, cursor: items[0].id, ...action })).toThrow("Invalid page");
    }));
  it(
    "accepts forward references, resumes children once and waits for all parents",
    () =>
      isolated(async (c, projectId) => {
        const tasks = [
          task("ship", ["draft"], "review"),
          task("draft", ["a", "b"], "draft"),
          task("a"),
          task("b"),
        ];
        expect(await work.addTasks(c, { projectId, tasks })).toEqual({ added: 4, duplicates: 0 });
        const second = [...tasks];
        second[1] = task("draft", ["b", "a"], "draft");
        expect((await work.addTasks(c, { projectId, tasks: second })).duplicates).toBe(4);
        expect((await work.readWork(c, { projectId })).counts).toEqual({ ready: 2, waiting: 2 });
        const plan = await work.capacity(c, { projectId });
        expect(plan).toMatchObject({
          open: 4,
          estimated: 4,
          unit: "seconds",
          total: 80,
          critical: 60,
          pathLength: 3,
        });
        const initial = await work.claimTasks(c, {
          projectId,
          kind: "draft",
          count: 1,
          requestKey: "draft:empty",
        });
        expect(initial.tasks).toHaveLength(0);
        const [one, two] = (await work.claimTasks(c, { projectId, count: 4 })).tasks;
        expect(one.kind).toBe("research");
        const firstDone = await work.finishTask(c, { projectId, ...completion(one) });
        expect(firstDone.unlocked).toBe(0);
        expect((await work.claimTasks(c, { projectId, count: 1 })).tasks).toHaveLength(0);
        const hold = await work.finishTask(c, { projectId, ...completion(two), state: "held" });
        expect(await work.capacity(c, { projectId })).toMatchObject({ holds: 1, blocked: 2, open: 3 });
        await work.returnTask(c, { projectId, taskId: two.id, revision: hold.revision });
        const [resume] = (await work.claimTasks(c, { projectId, count: 1 })).tasks;
        expect(resume.id).toBe(two.id);
        const duplicate = await Promise.all(
          Array.from({ length: 8 }, () => work.finishTask(c, { projectId, ...completion(resume) })),
        );
        expect(duplicate.reduce((sum, r) => sum + r.unlocked, 0)).toBe(1);
        const stale = await work.claimTasks(c, {
          projectId,
          kind: "draft",
          count: 1,
          requestKey: "draft:empty",
        });
        expect(stale).toMatchObject({ replayed: true, tasks: [] });
        const [draft] = (
          await work.claimTasks(c, { projectId, kind: "draft", count: 1, requestKey: "draft:fresh" })
        ).tasks;
        const inspect = await work.detail(c, { projectId, taskId: draft.id });
        expect(inspect.history.map((h) => h.state)).toEqual(["leased", "ready", "waiting"]);
        expect(inspect.prerequisites.map((t) => t.state)).toEqual(["done", "done"]);
        expect(inspect.dependentCount).toBe(1);
        await work.configure(c, { projectId, revision: 0, paused: true, slots: 4 });
        await expect(
          work.configure(c, { projectId, revision: 0, paused: false, slots: 8 }),
        ).rejects.toMatchObject({ status: 409 });
        expect((await work.finishTask(c, { projectId, ...completion(draft) })).unlocked).toBe(1);
        await expect(work.claimTasks(c, { projectId, count: 1 })).rejects.toThrow("paused");
        await work.configure(c, { projectId, revision: 1, paused: false, slots: 4 });
        const [review] = (await work.claimTasks(c, { projectId, count: 1 })).tasks;
        expect(review.requestKey).toBe("ship");
        await work.finishTask(c, { projectId, ...completion(review) });
        expect((await work.readWork(c, { projectId })).counts).toEqual({ done: 4 });
        await work.addTasks(c, { projectId, tasks: [task("after", ["ship"])] });
        expect(
          (await work.readWork(c, { projectId, state: "ready" })).tasks?.map((t) => t.requestKey),
        ).toEqual(["after"]);
      }),
    30000,
  );
  it("rejects invalid edges or conflicting keys atomically and scopes foreign keys", () =>
    isolated(async (c, projectId) => {
      const other = await work.createProject(c, { key: "other", name: "Other", slots: 1 });
      await expect(work.createProject(c, { key: "other", name: "Other", slots: 2 })).rejects.toThrow(
        "already used",
      );
      await work.addTasks(c, { projectId, tasks: [task("base")] });
      await work.addTasks(c, { projectId: other.id, tasks: [task("foreign")] });
      for (const tasks of [
        [task("one", ["one"])],
        [task("one", ["two"]), task("two", ["one"])],
        [task("one", ["base", "base"])],
        [task("one", ["unknown"])],
        [task("one", ["foreign"])],
        [task("one"), task("base", ["one"])],
        [{ ...task("base"), estimateSeconds: 45 }],
        [task("one"), task("one")],
      ])
        await expect(work.addTasks(c, { projectId, tasks })).rejects.toBeInstanceOf(OpError);
      const [local] = await prisma.salesTask.findMany({ where: { projectId } });
      const [remote] = await prisma.salesTask.findMany({ where: { projectId: other.id } });
      await expect(
        prisma.salesTaskDependency.create({ data: { projectId, taskId: local.id, requiredId: remote.id } }),
      ).rejects.toMatchObject({ code: "P2003" });
      expect(await prisma.salesTask.count({ where: { projectId } })).toBe(1);
      await expect(work.detail(c, { projectId, taskId: remote.id })).rejects.toMatchObject({ status: 404 });
      await expect(work.capacity({ ...c, userId: "other" }, { projectId })).rejects.toMatchObject({
        status: 404,
      });
    }));
  it(
    "replays a lost allocation without replacing stale leases and rolls back mixed reports",
    () =>
      isolated(async (c, projectId) => {
        const agent = { ...c, actor: "agent:second" };
        await work.addTasks(c, { projectId, tasks: Array.from({ length: 20 }, (_, i) => task("q" + i)) });
        const req = { projectId, count: 3, requestKey: "pull-01" };
        const race = await Promise.all(Array.from({ length: 25 }, () => work.claimTasks(c, req)));
        expect(race.filter((r) => !r.replayed)).toHaveLength(1);
        expect(new Set(race.map((r) => r.tasks.map((t) => t.id).join()))).toHaveLength(1);
        const selected = race[0].tasks;
        const other = await work.claimTasks(agent, req);
        expect(other.tasks).toHaveLength(3);
        expect((await work.readWork(c, { projectId, owner: "me" })).tasks).toHaveLength(3);
        await expect(work.claimTasks(c, { ...req, kind: "review" })).rejects.toThrow("different options");
        await expect(
          work.reportTasks(c, { projectId, results: [completion(selected[0]), completion(other.tasks[1])] }),
        ).rejects.toThrow("Lease");
        await expect(
          work.reportTasks(c, { projectId, results: [completion(selected[0]), completion(selected[0])] }),
        ).rejects.toThrow("Duplicate");
        expect((await work.readWork(c, { projectId, state: "done" })).tasks).toHaveLength(0);
        const report = { projectId, results: selected.slice(0, 2).map(completion) };
        const a = await work.reportTasks(c, report),
          b = await work.reportTasks(c, report);
        expect(a.tasks).toEqual(b.tasks);
        expect(b.replayed).toBe(2);
        const res = await work.claimTasks(c, req);
        expect(res.stale).toBe(2);
        expect(res.tasks).toEqual([selected[2]]);
        expect(await prisma.salesDispatch.count({ where: { projectId } })).toBe(2);
        const hashes = JSON.stringify(await prisma.salesDispatch.findMany({ where: { projectId } }));
        for (const value of [c.actor, agent.actor, "pull-01", "Synthetic"])
          expect(hashes).not.toContain(value);
      }),
    30000,
  );
  it("only extends a fresh revision during the final five minutes and caps total tenure", () =>
    isolated(async (c, projectId) => {
      await work.addTasks(c, { projectId, tasks: [task("one")] });
      const [t] = (await work.claimTasks(c, { projectId, count: 1 })).tasks;
      const req = { projectId, taskId: t.id, revision: t.revision };
      await expect(work.extendTask(c, req)).rejects.toThrow("last five");
      const shift = (elapsed: number) =>
        prisma.salesTask.update({
          where: { id: t.id },
          data: {
            leaseStartedAt: new Date(Date.now() - elapsed),
            leaseUntil: new Date(Date.now() + 240000),
          },
        });
      await shift(660000);
      await expect(work.extendTask({ ...c, actor: "other" }, req)).rejects.toThrow("Lease");
      const extended = await work.extendTask(c, req);
      expect((await work.extendTask(c, req)).replayed).toBe(true);
      expect(extended.revision).toBe(t.revision + 1);
      await expect(work.finishTask(c, { projectId, ...completion(t) })).rejects.toThrow("Lease");
      await shift(3361000);
      await expect(work.extendTask(c, { ...req, revision: extended.revision })).rejects.toThrow("One-hour");
      await prisma.salesTask.update({ where: { id: t.id }, data: { leaseUntil: new Date(0) } });
      await expect(work.extendTask(c, { ...req, revision: extended.revision })).rejects.toThrow("Lease");
      expect((await work.readWork(c, { projectId, state: "held" })).tasks).toHaveLength(1);
    }));
});
it.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "withdraws one delegate or all agents while preserving the seller's work",
  () =>
    isolated(async (c, projectId) => {
      const { revokeGrant } = await import("@/lib/oauth-server");
      const { updateOutreachSettings } = await import("@/lib/outreach/settings");
      const { lockMembership, withdrawWork } = await import("@/lib/sales/authority");
      const userId = c.userId;
      const app = await prisma.oauthClient.create({
        data: { clientId: crypto.randomUUID(), name: "Synthetic client" },
      });
      try {
        await prisma.admetosWorkspace.create({
          data: { issuer: "https://issuer.invalid", orgId: crypto.randomUUID(), workspaceId: userId },
        });
        await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
        await work.addTasks(c, { projectId, tasks: Array.from({ length: 15 }, (_, i) => task("t" + i)) });
        const grant = await prisma.oauthGrant.create({
          data: {
            accountId: userId,
            userId,
            clientRowId: app.id,
            redirectUri: "https://client.invalid/callback",
          },
        });
        const key = await prisma.apiKey.create({
          data: { userId, name: "Synthetic", hashedKey: crypto.randomUUID(), prefix: "test", last4: "0000" },
        });
        const client = { userId, actor: "mcp:grant:" + grant.id },
          machine = { userId, actor: "mcp:" + key.id };
        const assistant = { userId, actor: "internal:" + userId };
        const governed = { userId, actor: "mcp:admetos:agt_synthetic_12345" };
        const humanMcp = { userId, actor: "mcp:" + userId };
        const [personal, withGrant, withKey] = await Promise.all(
          [c, client, machine, assistant, governed, humanMcp].map(
            async (actor) => (await work.claimTasks(actor, { projectId, count: 1 })).tasks[0],
          ),
        );
        await revokeGrant(grant.id, "user");
        await revokeGrant(grant.id, "user");
        await expect(work.finishTask(client, { projectId, ...completion(withGrant) })).rejects.toMatchObject({
          status: 403,
        });
        expect((await work.readWork(c, { projectId })).counts).toMatchObject({ held: 1, leased: 5 });
        await prisma.$transaction(async (tx) => {
          await lockMembership(tx, userId);
          await tx.apiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
          await withdrawWork(tx, userId, { delegate: key.id });
        });
        await expect(work.finishTask(machine, { projectId, ...completion(withKey) })).rejects.toMatchObject({
          status: 403,
        });
        expect((await work.readWork(c, { projectId })).counts).toMatchObject({ held: 2, leased: 4 });
        await expect(work.configure(assistant, { projectId, paused: true, slots: 1 })).rejects.toMatchObject({
          status: 403,
        });
        const burst = Array.from({ length: 30 }, () => work.claimTasks(governed, { projectId, count: 1 }));
        await Promise.all([
          updateOutreachSettings(userId, { agentAccessEnabled: false }),
          Promise.allSettled(burst),
        ]);
        for (const actor of [assistant, governed, humanMcp]) {
          await expect(work.readWork(actor, { projectId })).rejects.toThrow("switched off");
          await expect(work.claimTasks(actor, { projectId, count: 1 })).rejects.toThrow("switched off");
        }
        const leases = await work.readWork(c, { projectId, state: "leased" });
        expect(leases.tasks?.map((t) => t.id)).toEqual([personal.id]);
        await work.finishTask(c, { projectId, ...completion(personal) });
        await updateOutreachSettings(userId, { agentAccessEnabled: true });
        const after = await work.readWork(governed, { projectId });
        expect(after.counts?.held).toBeGreaterThanOrEqual(5);
        expect(after.counts?.done).toBe(1);
        await prisma.teamMember.deleteMany({ where: { workspaceId: userId } });
        await expect(work.claimTasks(humanMcp, { projectId, count: 1 })).rejects.toMatchObject({
          status: 403,
        });
      } finally {
        await prisma.oauthClient.delete({ where: { id: app.id } });
      }
    }),
  30000,
);
