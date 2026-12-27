import { afterEach, describe, it, expect, vi } from "vitest";
import { salesRead } from "@/lib/sales/read";
import { salesReadLimit } from "@/lib/sales/human-limit";
import { humanRoute } from "@/lib/outreach/send-routes";

const fixture = vi.hoisted(() => ({ auth: vi.fn(), take: vi.fn() }));
vi.mock("@/lib/auth-utils", () => ({ getAuthContext: fixture.auth }));
vi.mock("@/lib/rate-limit", async (orig) => ({
  ...(await orig<typeof import("@/lib/rate-limit")>()),
  checkRateLimit: fixture.take,
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("sales read budgets", () => {
  it("keeps graph health and operations available during an intensive project review", async () => {
    const routes = new Map([
      ["graph", ["sales-graph-read", 12]],
      ["operations", ["sales-ops-read", 30]],
      ["research", ["sales-research-read", 60]],
      ["matches", ["sales-research-read", 60]],
      ["research_plans", ["sales-research-read", 60]],
      ["history", ["sales-research-read", 60]],
      ["plan", ["sales-detail-read", 60]],
      ["task", ["sales-detail-read", 60]],
      ["projects", ["sales-read", 90]],
      ["graph-unrecognized", ["sales-read", 90]],
    ]);
    fixture.take.mockResolvedValue({ success: true });
    for (const actor of ["a", "b"]) {
      fixture.auth.mockResolvedValue({
        account: { id: "team" },
        actor: { id: actor },
        workspaceRole: "member",
      });
      for (const [view, [name, budget]] of routes) {
        const { bucket, limit } = salesReadLimit(view);
        const result = await humanRoute("read", bucket, limit, async () => ({ ok: true }));
        expect(result.status).toBe(200);
        expect(fixture.take).toHaveBeenLastCalledWith("outreach-" + name + ":team:" + actor, budget, 60000);
      }
      await humanRoute("send", "outbox-decide", 120, async () => ({ ok: true }));
      expect(fixture.take).toHaveBeenLastCalledWith("outreach-outbox-decide:team", 120, 60000);
    }
  });
  it("retries the same read once with the same workspace and cancels abandoned retries", async () => {
    vi.useFakeTimers();
    const retry = () =>
      Promise.resolve(
        Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "2" } }),
      );
    const request = vi
      .fn()
      .mockImplementationOnce(retry)
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockImplementation(retry);
    vi.stubGlobal("fetch", request);
    const waiting = vi.fn();
    const controller = new AbortController();
    const value = salesRead("view=graph", "fixture", controller.signal, waiting);
    await vi.advanceTimersByTimeAsync(2000);
    expect(waiting).toHaveBeenCalledWith("Retrying in 2 seconds.");
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(101);
    expect(await value).toEqual({ ok: true });
    expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
    expect(request).toHaveBeenCalledWith(
      "/api/sales?view=graph",
      expect.objectContaining({ headers: { "x-scalar-view": "fixture" } }),
    );
    const second = salesRead("view=plan", "fixture", controller.signal, waiting).catch((e) => e);
    await vi.advanceTimersByTimeAsync(150);
    controller.abort();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await second).toBe(controller.signal.reason);
    expect(request).toHaveBeenCalledTimes(3);
  });
});
