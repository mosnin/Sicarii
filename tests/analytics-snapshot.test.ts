import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { reportSnapshot } from "@/lib/analytics/snapshot";
import { loadWorkspaceAnalytics } from "@/lib/analytics";

const mock = vi.hoisted(() => ({
  transaction: vi.fn(),
  read: vi.fn(),
  exec: vi.fn(),
  auth: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: mock.transaction } }));
vi.mock("@/lib/sales/authority", () => ({ workAccess: mock.auth }));
const who = { userId: "workspace", actor: "human:person" };
const issuer = "https://accounts.example.test";
const tx = { $queryRaw: mock.read, $executeRaw: mock.exec };
let clock = 0;
const now = new Date("2026-10-02T03:00:00Z");
const visible = { binding: { issuer, orgId: "org_reported" } };
const statement = Prisma.sql`SELECT 1`;
beforeEach(() => {
  vi.stubEnv("ADMETOS_ISSUER", issuer);
  clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  mock.transaction.mockReset().mockImplementation(async (fn) => {
    clock += 10;
    return fn(tx);
  });
  mock.auth.mockReset().mockResolvedValue(visible);
  mock.read.mockReset().mockImplementation(async (s) => {
    if (Array.isArray(s)) return [{ now }];
    clock += 250;
    return [];
  });
  mock.exec.mockReset().mockResolvedValue(1);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Workspace reports share one cancellation deadline", () => {
  it("sets the database deadline before access and spends it across all grouped queries", async () => {
    await expect(loadWorkspaceAnalytics(who, new URLSearchParams())).rejects.toThrow("reconcile");
    expect(mock.transaction).toHaveBeenCalledTimes(1);
    expect(mock.transaction.mock.calls[0][1].isolationLevel).toBe("RepeatableRead");
    expect(mock.auth).toHaveBeenCalledWith(tx, who, { tool: "sales_analytics" });
    expect(mock.read.mock.calls[0][0].join("?")).toContain("set_config('statement_timeout', ?,true)");
    expect(mock.read.mock.invocationCallOrder[0]).toBeLessThan(mock.auth.mock.invocationCallOrder[0]);
    expect(mock.auth.mock.invocationCallOrder[0]).toBeLessThan(mock.exec.mock.invocationCallOrder[0]);
    expect(mock.read.mock.calls.slice(1)).toHaveLength(5);
    expect(mock.exec.mock.calls.map((call) => Number(call[1]))).toEqual([4990, 4740, 4490, 4240, 3990]);
    for (const [i, [q]] of mock.read.mock.calls.slice(1).entries()) {
      expect(mock.exec.mock.invocationCallOrder[i]).toBeLessThan(mock.read.mock.invocationCallOrder[i + 1]);
      expect(q.values).toContain(who.userId);
      expect(q.values).toContainEqual(new Date("2026-09-03T00:00:00Z"));
      expect(q.values).toContainEqual(now);
    }
  });
  it("never resets the budget on authorization retry and discards late results", async () => {
    mock.auth.mockImplementationOnce(async () => {
      clock += 2600;
      throw { code: "P2034" };
    });
    await expect(
      reportSnapshot(who, "sales_analytics", async (s) => {
        const v = await s.query(statement);
        clock += 2300;
        return v;
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(mock.auth).toHaveBeenCalledTimes(2);
    expect(mock.exec.mock.calls.map((v) => v[1])).toEqual(["2380"]);
  });
  it.each([
    { meta: { code: "57014" } },
    { meta: { driverAdapterError: { cause: { originalCode: "57014" } } } },
  ])("handles a cancelled statement with no partial results", async (err) => {
    mock.exec.mockRejectedValueOnce(err);
    await expect(loadWorkspaceAnalytics(who, new URLSearchParams())).rejects.toMatchObject({ status: 422 });
    expect(mock.transaction).toHaveBeenCalledTimes(1);
    expect(mock.read).toHaveBeenCalledTimes(1);
  });
  it.each([null, { issuer: "https://other.example.test", orgId: "org_reported" }])(
    "rejects missing or replaced bindings before reading aggregates",
    async (binding) => {
      mock.auth.mockResolvedValueOnce({ binding });
      await expect(loadWorkspaceAnalytics(who, new URLSearchParams("userId=other"))).rejects.toMatchObject({
        status: 403,
      });
      expect(mock.read).toHaveBeenCalledTimes(1);
      expect(mock.exec).not.toHaveBeenCalled();
    },
  );
  it("refuses repeated or non-integral horizons", async () => {
    for (const h of ["", "0", "91", "12.5", "03", "1&horizonDays=2"]) {
      expect(() => loadWorkspaceAnalytics(who, new URLSearchParams("horizonDays=" + h))).toThrow();
    }
    expect(mock.transaction).not.toHaveBeenCalled();
  });
});
