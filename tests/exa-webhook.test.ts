// The Exa monitor callback writes into a person's CRM. Its URL is handed to a
// third party, so the token in it must open exactly one monitor: a token that
// leaked from one monitor's URL must not write into anyone else's CRM.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  monitors: [] as { id: string; userId: string; exaMonitorId: string | null; autoAdd: boolean }[],
  runs: [] as { userId: string; monitorId: string }[],
  added: [] as string[],
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    intentMonitor: {
      findUnique: async ({ where }: { where: { id: string } }) => db.monitors.find((m) => m.id === where.id) ?? null,
      findFirst: async ({ where }: { where: { exaMonitorId: string } }) =>
        db.monitors.find((m) => m.exaMonitorId === where.exaMonitorId) ?? null,
      update: async () => ({}),
    },
    monitorRun: {
      create: async ({ data }: { data: { userId: string; monitorId: string } }) => {
        db.runs.push({ userId: data.userId, monitorId: data.monitorId });
        return data;
      },
    },
  },
}));

vi.mock("@/lib/radar-extract", () => ({
  extractAndAddToCrm: async (userId: string) => {
    db.added.push(userId);
    return { entitiesAdded: 1, contactsAdded: 0 };
  },
}));

import { exaWebhookToken, exaWebhookTokenValid } from "@/lib/exa";
import { POST } from "@/app/api/webhooks/exa/route";

function deliver(query: string, exaMonitorId: string) {
  return POST(
    new NextRequest(`https://tryscalar.xyz/api/webhooks/exa?${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ monitor_id: exaMonitorId, results: [{ url: "https://news.example/a", title: "A" }] }),
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("EXA_WEBHOOK_SECRET", "exa-test-secret");
  db.monitors = [
    { id: "mon_alice", userId: "alice", exaMonitorId: "exa_alice", autoAdd: true },
    { id: "mon_bob", userId: "bob", exaMonitorId: "exa_bob", autoAdd: true },
  ];
  db.runs = [];
  db.added = [];
});

describe("the Exa webhook token", () => {
  it("is different for every monitor and opens only its own", () => {
    const alice = exaWebhookToken("mon_alice");
    expect(alice).toBeTruthy();
    expect(exaWebhookToken("mon_bob")).not.toBe(alice);
    expect(exaWebhookTokenValid("mon_alice", alice)).toBe(true);
    expect(exaWebhookTokenValid("mon_bob", alice)).toBe(false);
  });

  it("writes a run into the monitor its token was made for", async () => {
    const res = await deliver(`m=mon_alice&t=${exaWebhookToken("mon_alice")}`, "exa_alice");
    expect(res.status).toBe(200);
    expect(db.added).toEqual(["alice"]);
    expect(db.runs).toEqual([{ userId: "alice", monitorId: "mon_alice" }]);
  });

  it("cannot be used to write into another person's monitor", async () => {
    const leaked = exaWebhookToken("mon_alice");
    const named = await deliver(`m=mon_bob&t=${leaked}`, "exa_bob");
    expect(named.status).toBe(401);
    const swapped = await deliver(`m=mon_alice&t=${leaked}`, "exa_bob");
    expect(swapped.status).toBe(200);
    expect(db.added).toEqual([]);
    expect(db.runs).toEqual([]);
  });

  it("refuses a callback that names no monitor", async () => {
    const res = await deliver(`t=${exaWebhookToken("mon_alice")}`, "exa_alice");
    expect(res.status).toBe(401);
    expect(db.runs).toEqual([]);
  });
});
