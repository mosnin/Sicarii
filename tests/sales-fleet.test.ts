import { describe, it, expect } from "vitest";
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
  expect(candidates(raw, q)).toMatchObject({ saved: false, people: [{ name: q.fullName, domain: q.domain }] });
  expect(candidates(raw, q).people[0]).not.toHaveProperty("email");
});
it("uses a fixed read-only Treg route, wallet ceiling and receipt", async () => {
  const catalogCall = vi.fn(async () => ({
    receipt: { id: "r" },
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
  await expect(prospects("local", { ...q, maxCostMicros: 500 }, { catalogCall, catalogDescribe })).rejects.toThrow(
    "ceiling",
  );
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
    await observed("scalar.sales.claim", async () => true, "00-" + "1".repeat(32) + "-" + "2".repeat(16) + "-00");
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("isolated Postgres fleet", () => {
  it("bounds concurrent claims, fences old revisions and holds side effects", async () => {
    const key = crypto.randomUUID();
    const user = await prisma.user.create({ data: { clerkId: "sim-" + key, email: "sim@example.invalid" } });
    const admin = { userId: user.id, actor: "human" };
    try {
      const reads = await Promise.all(Array.from({ length: 24 }, () => getOutreachSettings(user.id)));
      expect(new Set(reads.map((r) => r.id)).size).toBe(1);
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
      const done = { projectId, taskId: t.id, revision: t.revision, state: "done" as const, result: "Evidence 1" };
      await expect(work.finishTask(admin, done)).rejects.toThrow("Lease");
      await expect(work.claimTasks({ ...c, userId: key }, { projectId, count: 2 })).rejects.toThrow("not found");
      await work.configure(admin, { projectId, slots: 12, paused: true });
      await expect(work.claimTasks(admin, { projectId, count: 1 })).rejects.toThrow("paused");
      await work.finishTask(c, done);
      await work.finishTask(c, done);
      await work.configure(admin, { projectId, slots: 12, paused: false });
      await prisma.salesTask.updateMany({
        where: { projectId, state: "leased" },
        data: { leaseUntil: new Date(0) },
      });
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
