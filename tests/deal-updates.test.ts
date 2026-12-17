import { beforeEach, describe, expect, it, vi } from "vitest";
import { dealChange } from "@/lib/admetos/outbox";
import { closedAtFor, updatePipelineEntry } from "@/lib/deal-updates";

const entry = vi.hoisted(() => ({
  findFirst: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { $transaction: (write: (tx: unknown) => Promise<unknown>) => write({ pipelineEntry: entry }) },
}));

const won = { stage: "WON", amount: 100, currency: "USD" };
const live = { ...won, stage: "ENGAGING" };
const lost = { ...won, stage: "LOST" };

describe("deal revisions", () => {
  it.each([
    [live, won, "deal.won"], [won, lost, "deal.lost"], [lost, won, "deal.won"],
    [won, live, "deal.reopened"], [lost, live, "deal.reopened"],
    [won, { ...won, amount: 0 }, "deal.corrected"],
    [won, { ...won, currency: "EUR" }, "deal.corrected"],
    [won, { ...won, amount: null, currency: null }, "deal.corrected"],
    [won, { ...won }, null], [live, { ...live, amount: 999 }, null],
  ] as const)("compares snapshots %#", (before, after, name) => {
    expect(dealChange(before, after)).toBe(name);
  });

  it("retains a true close time through a value correction", () => {
    const now = new Date();
    expect(closedAtFor("WON", undefined, now)).toEqual({});
    expect(closedAtFor("WON", "WON", now)).toEqual({});
    expect(closedAtFor("LOST", "NEW", now)).toEqual({ closedAt: null });
    expect(closedAtFor("NEW", "WON", now)).toEqual({ closedAt: now });
  });

  beforeEach(() => { vi.clearAllMocks(); });
  it("scopes by owner and pipeline before writing", async () => {
    entry.findFirst.mockResolvedValueOnce(null);
    await expect(updatePipelineEntry("u", "p", "d", { stage: "LOST" })).rejects.toMatchObject({ status: 404 });
    expect(entry.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "d", userId: "u", pipelineId: "p" } }));
    expect(entry.updateMany).not.toHaveBeenCalled();
  });

  it("requires retry on a concurrent write and advances a frozen clock", async () => {
    const updatedAt = new Date("2099-12-01T00:00:00Z");
    entry.findFirst.mockResolvedValueOnce({ ...won, updatedAt });
    entry.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(updatePipelineEntry("u", "p", "d", { amount: 1, currency: "USD" })).rejects.toMatchObject({ status: 409 });
    const { where, data } = entry.updateMany.mock.calls[0][0];
    expect(where).toEqual({ id: "d", userId: "u", pipelineId: "p", updatedAt });
    expect(data.updatedAt.getTime()).toBe(updatedAt.getTime() + 1);
    expect(data).not.toHaveProperty("closedAt");
    expect(entry.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it.each([-1, 1.2, 2147483648, Number.NaN])("rejects invalid minor units %s", async amount => {
    await expect(updatePipelineEntry("u", "p", "d", { amount, currency: "USD" })).rejects.toMatchObject({ status: 400 });
    expect(entry.findFirst).not.toHaveBeenCalled();
  });
});
