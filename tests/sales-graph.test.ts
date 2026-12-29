import { it, expect, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import * as work from "@/lib/sales/work";
import { syncGraph, graphStatus, setGraph } from "@/lib/sales/graph";
import { withdrawWork } from "@/lib/sales/authority";

it.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "projects only current pseudonyms, retries failures and fences purges",
  async () => {
    const secret = crypto.randomUUID(),
      issuer = "https://accounts-" + secret + ".invalid";
    const { id: userId } = await prisma.user.create({
      data: { clerkId: "synthetic-graph-" + secret, email: secret + "@example.invalid" },
    });
    const caller = { userId, actor: "human:" + userId };
    let fail = true;
    const bodies: string[] = [];
    const fake = vi.fn(async (input: RequestInfo | URL, options: RequestInit) => {
      expect(input).toBe("https://test-graph.databases.neo4j.io/db/neo4j/query/v2");
      expect(options.redirect).toBe("error");
      bodies.push(String(options.body));
      const { parameters: q } = JSON.parse(String(options.body));
      if (fail) return Response.json({ errors: [{ message: "synthetic" }] });
      if (q.rows) {
        const busy = await syncGraph();
        expect(busy.busy).toBe(true);
        return Response.json({ data: { values: [[q.rows.length]] } });
      }
      return Response.json({ data: { values: [[3]] } });
    });
    vi.stubEnv("NEO4J_URI", "neo4j+s://test-graph.databases.neo4j.io");
    vi.stubEnv("NEO4J_DATABASE", "neo4j");
    vi.stubEnv("NEO4J_PASSWORD", "synthetic");
    vi.stubEnv("NEO4J_USERNAME", "neo4j");
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    vi.stubGlobal("fetch", fake);
    try {
      await prisma.admetosWorkspace.create({ data: { workspaceId: userId, issuer, orgId: secret } });
      await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
      const { id: projectId } = await work.createProject(caller, {
        key: secret,
        name: "Test " + secret,
        slots: 2,
      });
      await work.addTasks(caller, {
        projectId,
        tasks: [
          { key: "first", title: secret, kind: "research" },
          { key: "review", title: "Read " + secret, kind: "review", dependsOn: ["first"] },
        ],
      });
      const [t] = (await work.claimTasks(caller, { projectId, count: 2 })).tasks;
      await work.finishTask(caller, {
        projectId,
        taskId: t.id,
        revision: t.revision,
        state: "done",
        result: secret,
      });
      expect((await graphStatus(caller)).pending).toBe(5);
      await expect(syncGraph()).rejects.toMatchObject({ status: 503 });
      expect((await graphStatus(caller)).pending).toBe(5);
      fail = false;
      expect(await syncGraph()).toMatchObject({ projected: 5, tasks: 2, purged: 0 });
      expect(fake).toHaveBeenCalledTimes(2);
      expect((await graphStatus(caller)).pending).toBe(0);
      expect(bodies[0]).toEqual(bodies[1]);
      const nodes = JSON.parse(bodies[1]).parameters.rows;
      for (const n of nodes) {
        expect(Object.keys(n).sort()).toEqual([
          "generation",
          "parents",
          "project",
          "revision",
          "state",
          "task",
          "workspace",
        ]);
        expect(n.workspace).toMatch(/^[a-f0-9]{64}$/);
      }
      const first = nodes.find((n: { state: string }) => n.state === "done");
      expect(first.revision).toBe(2);
      expect(nodes.find((n: { state: string }) => n.state === "ready").parents).toEqual([first.task]);
      for (const value of [secret, userId, projectId, t.id, caller.actor])
        expect(bodies[1]).not.toContain(value);
      expect((await syncGraph()).tasks).toBe(0);
      await expect(
        setGraph({ ...caller, actor: "internal:" + userId }, { enabled: false, revision: 0 }),
      ).rejects.toMatchObject({ status: 403 });
      await setGraph(caller, { enabled: false, revision: 0 });
      await expect(setGraph(caller, { enabled: true, revision: 0 })).rejects.toMatchObject({ status: 409 });
      expect(await syncGraph()).toMatchObject({ purged: 3, tasks: 0 });
      expect((await graphStatus(caller)).pending).toBe(2);
      await setGraph(caller, { enabled: true, revision: 1 });
      expect(await syncGraph()).toMatchObject({ projected: 2, tasks: 2 });
      expect(JSON.parse(bodies.at(-1)!).parameters.rows[0].generation).toBe(2);
      await prisma.$transaction(async (tx) => {
        await tx.admetosWorkspace.update({ where: { workspaceId: userId }, data: { endedAt: new Date() } });
        await withdrawWork(tx, userId, "workspace");
      });
      expect(await syncGraph()).toMatchObject({ purged: 3, tasks: 0 });
      expect(JSON.parse(bodies.at(-1)!).parameters.minimum).toBe(3);
      expect(await syncGraph()).toMatchObject({ purged: 0, tasks: 0 });
      await prisma.user.delete({ where: { id: userId } });
      expect(await syncGraph()).toMatchObject({ purged: 3, tasks: 0 });
      expect(await prisma.salesGraphSpace.count({ where: { space: first.workspace } })).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  },
  30000,
);
