import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { POST as mcpPost } from "@/app/api/mcp/[transport]/route";
import { prisma } from "@/lib/prisma";
import { SCALAR_MCP_TOOLS } from "@/lib/admetos/mcp-tools";
import { generateApiKey, authenticateApiKey, authenticateApiKeyDetailed } from "@/lib/api-auth";
import { keyScope, keyAllows, type KeyProfile } from "@/lib/mcp/key-profiles";
import { sweepExpiredLeases } from "@/lib/sales/lease-sweep";
import * as work from "@/lib/sales/work";

const reads = SCALAR_MCP_TOOLS.filter((t) => t.effect === "read")
  .map((t) => t.name)
  .sort();
const projectTools = [
  "sales_claim",
  "sales_finish",
  "sales_plan",
  "sales_renew",
  "sales_report",
  "sales_task",
  "sales_work",
];

it("requires a valid stored scope and denies all malformed grants", () => {
  const good = { accessProfile: "worker", projectId: "one", expiresAt: new Date(120) };
  expect(keyScope(good, 119)).toEqual(good);
  expect(keyScope(good, 120)).toBeNull();
  for (const patch of [
    { accessProfile: "custom" },
    { projectId: null },
    { accessProfile: "observer" },
    { expiresAt: null },
    { expiresAt: new Date("bad") },
  ]) {
    expect(keyScope({ ...good, ...patch }, 0)).toBeNull();
  }
  expect(keyScope({ accessProfile: "workspace", projectId: null, expiresAt: null }, 1200)).not.toBeNull();
  for (const profile of ["observer", "coordinator", "worker"] as const)
    expect(keyAllows(profile, "unknown_tool", false)).toBe(false);
});

async function fixture(check: (owner: work.Caller, projectId: string, otherId: string) => Promise<void>) {
  const salt = crypto.randomUUID();
  const { id: userId } = await prisma.user.create({
    data: { clerkId: salt, email: salt + "@example.invalid", accountType: "workspace" },
  });
  const owner = { userId, actor: "human:" + userId };
  try {
    await prisma.admetosWorkspace.create({
      data: { workspaceId: userId, issuer: "https://issuer.invalid", orgId: salt },
    });
    await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
    const project = (name: string) => work.createProject(owner, { key: name, name, slots: 10 });
    await check(owner, (await project("Selected")).id, (await project("Private")).id);
  } finally {
    await prisma.agentCallLog.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
  }
}

async function issue(
  userId: string,
  accessProfile: KeyProfile,
  projectId: string | null = null,
  seconds = 1800,
) {
  const { plaintext, ...data } = generateApiKey();
  const expiresAt = new Date(Date.now() + seconds * 1000);
  const key = await prisma.apiKey.create({
    data: { ...data, userId, name: accessProfile, accessProfile, projectId, expiresAt },
  });
  return { key, plaintext, caller: { userId, actor: "mcp:" + key.id } };
}

async function connect(token: string, run: (client: Client) => Promise<void>) {
  const client = new Client({ name: "scope-lab", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("https://example.invalid/api/mcp/mcp"), {
    requestInit: { headers: { authorization: "Bearer " + token } },
    fetch: async (input, init) => mcpPost(new Request(input, init)),
  });
  await client.connect(transport);
  try {
    await run(client);
  } finally {
    await client.close();
  }
}
const add = (projectId: string, key = "item") => ({
  projectId,
  tasks: [{ key, kind: "research" as const, title: "Review", dependsOn: [] }],
});

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("delegated access on PostgreSQL", () => {
  it("advertises only granted tools in concurrent MCP sessions and applies the same policy to direct payments", () =>
    fixture(async ({ userId }, id, other) => {
      const [worker, observer, coordinator, full] = await Promise.all([
        issue(userId, "worker", id),
        issue(userId, "observer"),
        issue(userId, "coordinator", id),
        issue(userId, "workspace"),
      ]);
      for (const key of [worker, observer, coordinator])
        expect(await authenticateApiKey(key.plaintext)).toBeNull();
      expect((await authenticateApiKey(full.plaintext))?.id).toBe(userId);
      const cases = [
        [worker, projectTools],
        [coordinator, [...projectTools, "sales_enqueue"].sort()],
        [observer, reads],
        [full, SCALAR_MCP_TOOLS.map((t) => t.name).sort()],
      ] as const;
      await Promise.all(
        cases.map(([key, expected]) =>
          connect(key.plaintext, async (client) => {
            const tools = (await client.listTools()).tools;
            expect(tools.map((t) => t.name).sort()).toEqual(expected);
            const isProject = !!key.key.projectId;
            const listing = await client.callTool({ name: "sales_work", arguments: {} });
            expect(listing.isError).toBeFalsy();
            expect(JSON.stringify(listing.content)).toContain(id);
            expect(JSON.stringify(listing.content).includes(other)).toBe(!isProject);
            if (isProject) {
              const denied = await client.callTool({ name: "sales_work", arguments: { projectId: other } });
              expect(denied.isError).toBe(true);
              expect(JSON.stringify(denied.content)).not.toContain("Private");
              const unlisted = await client.callTool({
                name: "sales_project",
                arguments: { key: "blocked", name: "Blocked" },
              });
              expect(unlisted.isError).toBe(true);
            }
          }),
        ),
      );
      expect(await prisma.salesProject.count({ where: { userId } })).toBe(2);
    }));

  it("rechecks the project and the delegated operation in the transaction", () =>
    fixture(async ({ userId }, projectId, other) => {
      const { caller: c } = await issue(userId, "worker", projectId);
      const planner = await issue(userId, "coordinator", projectId);
      const reader = await issue(userId, "observer");
      await work.addTasks(planner.caller, add(projectId));
      const task = (await work.claimTasks(c, { projectId, count: 1 })).tasks[0];
      expect(await work.detail(c, { projectId, taskId: task.id })).toBeDefined();
      expect((await work.readWork(c, { q: "Private" })).projects).toHaveLength(0);
      expect((await work.readWork(c, { cursor: projectId })).projects).toHaveLength(0);
      for (const attempt of [
        () => work.createProject(planner.caller, { key: "new", name: "New", slots: 1 }),
        () => work.addTasks(planner.caller, add(other)),
        () => work.addTasks(c, add(projectId, "extra")),
        () => work.claimTasks(reader.caller, { projectId, count: 1 }),
        () => work.claimTasks(c, { projectId: other, count: 1 }),
        () => work.capacity(c, { projectId: other }),
        () => work.detail(c, { projectId: other, taskId: task.id }),
        () => work.configure(c, { projectId, slots: 1, paused: true }),
      ])
        await expect(attempt()).rejects.toMatchObject({ status: 403 });
      await work.finishTask(c, {
        projectId,
        taskId: task.id,
        revision: task.revision,
        state: "done",
        result: "Done",
      });
      expect(await prisma.salesTask.count({ where: { projectId, state: "done" } })).toBe(1);
      expect(await prisma.salesTask.count({ where: { projectId: other } })).toBe(0);
    }));

  it("caps work at credential expiry, refuses renewals and materializes each hold once", () =>
    fixture(async ({ userId }, projectId) => {
      const { caller, key, plaintext } = await issue(userId, "coordinator", projectId, 120);
      await work.addTasks(caller, add(projectId));
      const task = (await work.claimTasks(caller, { projectId, count: 1 })).tasks[0];
      expect(task.leaseUntil).toEqual(key.expiresAt);
      const version = { projectId, taskId: task.id, revision: task.revision };
      await expect(work.extendTask(caller, version)).rejects.toMatchObject({ status: 409 });
      const at = new Date(0);
      await prisma.apiKey.update({ where: { id: key.id }, data: { expiresAt: at } });
      expect(await authenticateApiKeyDetailed(plaintext)).toBeNull();
      await expect(
        work.finishTask(caller, { ...version, state: "done", result: "late" }),
      ).rejects.toMatchObject({ status: 403 });
      await prisma.salesTask.update({ where: { id: task.id }, data: { leaseUntil: at } });
      const sweeps = await Promise.all(Array.from({ length: 6 }, () => sweepExpiredLeases(10, projectId)));
      expect(sweeps.reduce((sum, v) => v.held + sum, 0)).toBe(1);
      expect(
        await prisma.salesTask.findUnique({
          where: { id: task.id },
          select: { state: true, revision: true, leaseUntil: true },
        }),
      ).toEqual({ state: "held", revision: task.revision + 1, leaseUntil: null });
      expect(await prisma.salesReceipt.count({ where: { taskId: task.id, actor: "system:expiry" } })).toBe(1);
    }));

  it("stops authorizing all credentials after the Admetos installation ends", () =>
    fixture(async ({ userId }) => {
      const key = await issue(userId, "workspace");
      expect(await authenticateApiKeyDetailed(key.plaintext)).not.toBeNull();
      await prisma.admetosWorkspace.update({ where: { workspaceId: userId }, data: { endedAt: new Date() } });
      expect(await authenticateApiKeyDetailed(key.plaintext)).toBeNull();
      expect(await authenticateApiKey(key.plaintext)).toBeNull();
    }));
});
