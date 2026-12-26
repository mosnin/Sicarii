// An agent key's face colour: a palette name or nothing, only on the caller's
// own keys, and it changes nothing the key may do.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

let role = "admin";
type Row = { id: string; userId: string; orbColor: string | null };
const rows = new Map<string, Row>();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    apiKey: {
      findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
      updateMany: async ({ where, data }: { where: { id: string; userId: string }; data: Partial<Row> }) => {
        if (rows.get(where.id)?.userId !== where.userId) return { count: 0 };
        const row = { ...rows.get(where.id)!, ...data };
        rows.set(where.id, row);
        return { count: 1 };
      },
    },
  },
}));
vi.mock("@/lib/auth-utils", () => ({
  getAuthContext: async () => ({ account: { id: "u_me" }, workspaceRole: role }),
}));
vi.mock("@/lib/admetos/admin", () => ({
  adminChange: async (_: unknown, apply: (tx: unknown) => unknown) =>
    apply((await import("@/lib/prisma")).prisma),
}));

const patch = async (id: string, body: unknown) => {
  const { PATCH } = await import("@/app/api/keys/[id]/route");
  const req = new NextRequest(`https://x/api/keys/${id}`, { method: "PATCH", body: JSON.stringify(body) });
  return PATCH(req, { params: Promise.resolve({ id }) });
};

beforeEach(() => {
  role = "admin";
  rows.clear();
  rows.set("k_mine", { id: "k_mine", userId: "u_me", orbColor: null });
  rows.set("k_theirs", { id: "k_theirs", userId: "u_other", orbColor: null });
});

describe("PATCH /api/keys/[id]", () => {
  it("stores a palette colour and clears it", async () => {
    expect((await patch("k_mine", { orbColor: "lagoon" })).status).toBe(200);
    expect(rows.get("k_mine")!.orbColor).toBe("lagoon");
    expect((await patch("k_mine", { orbColor: null })).status).toBe(200);
    expect(rows.get("k_mine")!.orbColor).toBeNull();
  });

  it("reserves key changes for administrators", async () => {
    role = "member";
    expect((await patch("k_mine", { orbColor: "lagoon" })).status).toBe(403);
    expect(rows.get("k_mine")!.orbColor).toBeNull();
  });

  it("refuses a colour off the palette", async () => {
    const res = await patch("k_mine", { orbColor: "#ff0000" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Pick a colour from the palette." });
    expect(rows.get("k_mine")!.orbColor).toBeNull();
  });

  it("answers another account's key as not found", async () => {
    expect((await patch("k_theirs", { orbColor: "ember" })).status).toBe(404);
    expect(rows.get("k_theirs")!.orbColor).toBeNull();
  });
});
