import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "@/app/api/pipelines/[id]/entries/route";

const db = vi.hoisted(() => ({
  findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn(),
}));
vi.mock("@/lib/auth-utils", () => ({ getAuthenticatedUser: async () => ({ id: "owner" }) }));
vi.mock("@/lib/prisma", () => ({
  prisma: { pipeline: db, $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({ pipelineEntry: db }) },
}));
vi.mock("@/lib/admetos/bus", async (load) => ({
  ...await load<typeof import("@/lib/admetos/bus")>(), busConfig: () => null,
}));

const entryId = "11111111-1111-4111-8111-111111111111";
const updatedAt = new Date("2026-01-01T11:00:00Z");
const entry = { id: entryId, stage: "WON", amount: 100, currency: "USD", updatedAt };
const request = (body: object) => PATCH(new NextRequest("https://example.test/api/pipelines/p/entries", {
  method: "PATCH", body: JSON.stringify({ entryId, ...body }),
}), { params: Promise.resolve({ id: "p" }) });

describe("pipeline PATCH", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.findUnique.mockResolvedValue({ userId: "owner" });
    db.findFirst.mockResolvedValue(entry);
    db.updateMany.mockResolvedValue({ count: 1 });
    db.findUniqueOrThrow.mockResolvedValue(entry);
  });

  it.each([
    { amount: 100 }, { currency: "USD" }, { amount: 1, currency: null },
    { amount: 2147483648, currency: "USD" }, { amount: 0.1, currency: "USD" },
    { entryId: "bad" }, { stage: "expired" }, { dealScore: -1 },
  ])("rejects invalid input %# before writing", async patch => {
    expect((await request(patch)).status).toBe(400);
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it("does not retrieve another owner's deal", async () => {
    db.findUnique.mockResolvedValueOnce({ userId: "other" });
    expect((await request({ stage: "LOST" })).status).toBe(404);
    expect(db.findFirst).not.toHaveBeenCalled();
  });

  it("returns a conflict to a racing editor", async () => {
    db.updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await request({ stage: "NEW" })).status).toBe(409);
    expect(db.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("allows clearing both value fields, ignores untrusted ownership and preserves closure", async () => {
    db.findUniqueOrThrow.mockResolvedValueOnce({ ...entry, amount: null, currency: null });
    const response = await request({ amount: null, currency: null, userId: "other", closedAt: null });
    expect(response.status).toBe(200);
    expect((await response.json()).entry.amount).toBeNull();
    const { data } = db.updateMany.mock.calls[0][0];
    expect(data).toMatchObject({ amount: null, currency: null });
    expect(data).not.toHaveProperty("userId");
    expect(data).not.toHaveProperty("closedAt");
  });
});
