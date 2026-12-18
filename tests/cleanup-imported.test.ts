// /api/cleanup/imported removes the junk the Synthoz webhook once imported. It
// deletes in bulk from the account the caller is signed in to, which in a team
// is the shared workspace CRM, so it must never take a caller's list of tags
// (a member could empty the CRM by naming "discovery" or "manual"), and in a
// team only an admin may run it.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  contacts: [] as unknown[],
  entities: [] as unknown[],
  ctx: { account: { id: "ws_1" }, actor: { id: "user_1" }, workspaceRole: "member" as string | null },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    contact: { deleteMany: (args: unknown) => (calls.contacts.push(args), { count: 2 }) },
    entity: { deleteMany: (args: unknown) => (calls.entities.push(args), { count: 3 }) },
    $transaction: async (ops: unknown[]) => Promise.all(ops),
  },
}));

vi.mock("@/lib/auth-utils", () => ({
  getAuthContext: async () => calls.ctx,
}));

import { POST } from "@/app/api/cleanup/imported/route";

function post(body: unknown) {
  return POST(
    new NextRequest("https://tryscalar.xyz/api/cleanup/imported", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  calls.contacts = [];
  calls.entities = [];
  calls.ctx = { account: { id: "ws_1" }, actor: { id: "user_1" }, workspaceRole: "admin" };
});

describe("POST /api/cleanup/imported", () => {
  it("removes only the Synthoz webhook imports from the caller's account", async () => {
    const res = await post({});
    expect(res.status).toBe(200);
    expect(calls.contacts).toEqual([{ where: { userId: "ws_1", source: { in: ["synthoz-webhook"] } } }]);
    expect(calls.entities).toEqual([{ where: { userId: "ws_1", source: { in: ["synthoz-webhook"] } } }]);
  });

  it("refuses any other source and deletes nothing", async () => {
    const res = await post({ sources: ["discovery", "manual", "synthoz-webhook"] });
    expect(res.status).toBe(400);
    expect(calls.contacts).toHaveLength(0);
    expect(calls.entities).toHaveLength(0);
  });

  it("refuses a team member and deletes nothing", async () => {
    calls.ctx.workspaceRole = "member";
    const res = await post({});
    expect(res.status).toBe(403);
    expect(calls.contacts).toHaveLength(0);
    expect(calls.entities).toHaveLength(0);
  });

  it("lets a person clean their own personal CRM", async () => {
    calls.ctx = { account: { id: "user_1" }, actor: { id: "user_1" }, workspaceRole: null };
    const res = await post({});
    expect(res.status).toBe(200);
    expect(calls.contacts).toHaveLength(1);
  });
});
