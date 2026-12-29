import { beforeEach, describe, expect, it, vi } from "vitest";
import { admitTurn, runAgentCall } from "@/lib/mcp/agent-access";
import { guardInternalTools } from "@/lib/mcp/internal-tools";
import { withTraceparent } from "@/lib/admetos/trace";

const state = vi.hoisted(() => ({
  insert: vi.fn(),
  auth: vi.fn(),
  settings: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { agentCallLog: { create: state.insert } } }));
vi.mock("@/lib/auth-utils", () => ({ getAuthContext: state.auth }));
vi.mock("@/lib/outreach/settings", () => ({ getOutreachSettings: state.settings }));

const ctx = {
  userId: "workspace",
  actor: { id: "key", label: "Worker" },
  surface: "mcp" as const,
  tool: "sales_work",
};
const principal = { account: { id: ctx.userId }, actor: { id: "ada" }, workspaceRole: "admin" };
const settings = { agentAccessEnabled: true, agentMayBuy: true };
const refused = (error: string) => ({ error });
const calls = () => state.insert.mock.calls.map(([query]) => query.data);
beforeEach(() => {
  vi.resetAllMocks();
  state.insert.mockResolvedValue({});
  state.auth.mockResolvedValue(principal);
  state.settings.mockResolvedValue(settings);
});
describe("executed and blocked operations", () => {
  it("keeps trace correlation without retaining tool values or exceptions", async () => {
    const traceId = "abc12345".repeat(4);
    const run = (fn: () => unknown) =>
      withTraceparent("00-" + traceId + "-1111111111111111-01", () => runAgentCall(ctx, fn, refused));
    await run(() => ({ content: "PRIVATE" }));
    await run(() => ({ isError: true, content: "PRIVATE" }));
    await run(() => ({ error: "PRIVATE" }));
    await expect(
      run(() => {
        throw new Error("PRIVATE");
      }),
    ).rejects.toThrow("PRIVATE");
    const entries = calls();
    expect(entries.map((e) => e.outcome)).toEqual(["succeeded", "failed", "failed", "failed"]);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        traceId,
        actorId: "key",
        tool: ctx.tool,
        surface: "mcp",
        allowed: true,
        reason: null,
      });
      expect(entry.durationMs).toBeGreaterThanOrEqual(0);
    }
    expect(JSON.stringify(entries)).not.toContain("PRIVATE");
  });
  it("refuses before dispatch on grant, kill switch, billing and unavailable access", async () => {
    const effect = vi.fn();
    await runAgentCall({ ...ctx, denied: "Workspace admin required." }, effect, refused);
    expect(state.settings).not.toHaveBeenCalled();
    state.settings.mockResolvedValueOnce({ ...settings, agentAccessEnabled: false });
    await runAgentCall(ctx, effect, refused);
    state.settings.mockRejectedValueOnce(new Error("PRIVATE"));
    await runAgentCall(ctx, effect, refused);
    state.settings.mockResolvedValueOnce({ ...settings, agentMayBuy: false });
    await runAgentCall({ ...ctx, tool: "sales_prospects" }, effect, refused);
    expect(effect).not.toHaveBeenCalled();
    expect(calls()).toHaveLength(4);
    for (const row of calls())
      expect(row).toMatchObject({ allowed: false, outcome: "denied", reason: expect.any(String) });
    expect(JSON.stringify(calls())).not.toContain("PRIVATE");
  });
  it("awaits a write failure, warns once and preserves a completed operation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      state.insert.mockRejectedValueOnce(new Error("PRIVATE"));
      expect(await runAgentCall(ctx, () => ({ value: 5 }), refused)).toEqual({ value: 5 });
      expect(warn.mock.calls).toEqual([["scalar.agent_log_unavailable"]]);
    } finally {
      warn.mockRestore();
    }
  });
  it("renews authority for each in-app step even during one active turn", async () => {
    const run = vi.fn(async (input: string) => ({ value: input }));
    const internal = "internal:ada";
    const tools = guardInternalTools(ctx.userId, internal, {
      sales_work: { execute: run },
      sales_prospects: { execute: run },
    });
    expect(await admitTurn(ctx.userId, { id: internal, label: "Scalar" })).toBeNull();
    expect(await tools.sales_work.execute("PRIVATE")).toEqual({ value: "PRIVATE" });
    state.settings.mockResolvedValueOnce({ ...settings, agentAccessEnabled: false });
    expect(await tools.sales_work.execute("PRIVATE")).toHaveProperty("error");
    state.auth.mockResolvedValueOnce({ ...principal, workspaceRole: "member" });
    expect(await tools.sales_prospects.execute("PRIVATE")).toHaveProperty("error");
    state.auth.mockResolvedValueOnce({ ...principal, actor: { id: "replacement" } });
    expect(await tools.sales_work.execute("PRIVATE")).toHaveProperty("error");
    state.auth.mockResolvedValueOnce({ ...principal, account: { id: "another workspace" } });
    expect(await tools.sales_work.execute("PRIVATE")).toHaveProperty("error");
    state.auth.mockRejectedValueOnce(new Error("expired"));
    expect(await tools.sales_work.execute("PRIVATE")).toHaveProperty("error");
    expect(run).toHaveBeenCalledTimes(1);
    expect(calls().map((e) => e.outcome)).toEqual(["admitted", "succeeded", ...Array(5).fill("denied")]);
    for (const row of calls()) expect(row.surface).toBe("internal");
    expect(JSON.stringify(calls())).not.toContain("PRIVATE");
  });
});
