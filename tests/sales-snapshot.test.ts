import { describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { readConflict, readSnapshot } from "@/lib/sales/snapshot";
import { workAccess } from "@/lib/sales/authority";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { OpError } from "@/lib/op-error";

describe("retry boundaries for an authorized read", () => {
  it("matches known postgres conflicts, never a message alone", () => {
    for (const e of [
      { code: "P2034" },
      { code: "P2010", meta: { code: "40001" } },
      { code: "P2010", meta: { driverAdapterError: { cause: { kind: "TransactionWriteConflict" } } } },
    ])
      expect(readConflict(e)).toBe(true);
    for (const e of [
      null,
      new Error("40001"),
      new OpError("Conflict", 409),
      { code: "P2002" },
      { code: "P2010", meta: { code: "23505" } },
    ])
      expect(readConflict(e)).toBe(false);
  });
});

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("concurrent access reads on PostgreSQL", () => {
  it("reopens the snapshot on a real conflict and checks the committed switch before returning", async () => {
    const id = randomUUID();
    await prisma.user.create({ data: { id, clerkId: "sim-" + id, email: id + "@example.invalid" } });
    try {
      const first = await getOutreachSettings(id);
      expect(first.agentAccessEnabled).toBe(true);
      const actor = { userId: id, actor: "internal:" + id };
      const request = async (turnOff: boolean) => {
        let count = 0;
        let release!: () => void;
        const change = new Promise<void>((resolve) => {
          release = resolve;
        });
        const result = readSnapshot(async (tx) => {
          const current = await tx.outreachSettings.findUniqueOrThrow({ where: { userId: id } });
          count++;
          // The competing writer commits between snapshot creation and the
          // locked access check. The callback itself must remain read-only.
          if (count === 1) await change;
          await workAccess(tx, actor, { tool: "sales_work" });
          return current.agentMayBuy;
        });
        await vi.waitFor(() => expect(count).toBe(1), { interval: 5, timeout: 2000 });
        await prisma.outreachSettings.update({
          where: { userId: id },
          data: turnOff ? { agentAccessEnabled: false } : { agentMayBuy: false },
        });
        release();
        if (turnOff) await expect(result).rejects.toMatchObject({ status: 403 });
        else await expect(result).resolves.toBe(false);
        expect(count).toBe(2);
      };
      await request(false);
      await request(true);
    } finally {
      await prisma.user.delete({ where: { id } });
    }
  });
  it("bounds retries and propagates permission failures immediately", async () => {
    const conflict = vi.fn(async () => {
      throw { code: "P2034" };
    });
    await expect(readSnapshot(conflict)).rejects.toMatchObject({ status: 409 });
    expect(conflict).toHaveBeenCalledTimes(4);
    const denied = vi.fn(async () => {
      throw new OpError("Denied", 403);
    });
    await expect(readSnapshot(denied)).rejects.toMatchObject({ status: 403 });
    expect(denied).toHaveBeenCalledTimes(1);
  });
});
