/**
 * Scalar's own way to the Admetos bus (Admetos ADR 0060), checked by the
 * conformance kit's delivery rules. The publisher is the production path with
 * only Postgres swapped for the in-memory fake (tests/admetos-fakes.ts): the
 * change is `createContact`, which writes the contact and its outbox row in
 * one transaction (`withEvents`); the recovery is the Inngest cron's
 * `drainOutbox`; dead letters are `listDeadLetters` and `redriveDeadLetter`,
 * what /api/cron/admetos-dead-letters serves an operator. Offline.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { busConfig, TokenCache } from "@/lib/admetos/bus";
import { DELIVERY_POLICY, publishVerdict, retryDelayMs } from "@/lib/admetos/delivery";
import { drainOutbox, listDeadLetters, redriveDeadLetter } from "@/lib/admetos/outbox";
import { createContact } from "@/lib/crm-operations";

import { FakeDb } from "./admetos-fakes";
import * as kit from "./support/admetos-conformance/index.js";
import { checkDelivery, DELIVERY_RULES, type PublisherUnderTest } from "./support/admetos-conformance/index.js";

// The write path imports the shared client; hand it the fake of the scenario.
const live = vi.hoisted(() => ({ db: {} as object }));
vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_t, key) => Reflect.get(live.db, key) }) }));

const ISSUER = "https://accounts.conformance.invalid";
const EVENTS_URL = "https://events.conformance.invalid";
const ORG = "org_delivery01";
const TENANT = "ws-delivery";

beforeAll(() => {
  vi.stubEnv("ADMETOS_ISSUER", ISSUER);
  vi.stubEnv("ADMETOS_CLIENT_ID", "scalar");
  vi.stubEnv("ADMETOS_CLIENT_SECRET", "placeholder-conformance-secret");
  vi.stubEnv("ADMETOS_EVENTS_URL", EVENTS_URL);
});
afterAll(() => vi.unstubAllEnvs());

/** Empty storage with one workspace mapped to an Admetos org. */
function fresh(): { db: FakeDb; client: PrismaClient } {
  const db = new FakeDb();
  db.t.workspaces.push({ id: "w1", workspaceId: TENANT, issuer: ISSUER, orgId: ORG });
  const client = db.client();
  live.db = client;
  return { db, client };
}

function scalarPublisher(): PublisherUnderTest {
  const { client } = fresh();
  const cache = new TokenCache();
  let n = 0;
  return {
    async change() {
      live.db = client;
      await createContact(TENANT, { name: `Ada Lovelace ${++n}`, email: `ada${n}@acme.invalid`, company: "Acme" });
    },
    async recover(platform, now) {
      live.db = client;
      await drainOutbox(client, { cfg: busConfig(), deps: { fetch: platform.fetch, now: () => now, cache }, now: new Date(now) });
    },
    deadLetters: () => listDeadLetters(client),
    async redrive(eventId, now) {
      await redriveDeadLetter(client, eventId, new Date(now));
    },
  };
}

describe("the delivery contract copied from Admetos (src/lib/admetos/delivery.ts)", () => {
  it("reads the bus's answers and schedules retries as the kit does", () => {
    const answers: [number | null, unknown][] = [
      [null, null], [200, null], [202, null], [400, null], [401, null], [403, null], [404, null], [408, null], [409, null],
      [422, { code: "cycle" }], [422, { code: "hop_limit" }], [425, null], [429, null], [429, { code: "unlinked_budget" }], [500, null], [503, null],
    ];
    for (const [status, body] of answers) expect(publishVerdict(status, body)).toBe(kit.publishVerdict(status, body));
    for (let a = 1; a <= 12; a++) expect(retryDelayMs(a)).toBe(kit.retryDelayMs(a));
    expect({ ...DELIVERY_POLICY }).toEqual({ ...kit.DEFAULT_DELIVERY_POLICY });
  });
});

describe("Scalar delivery (Admetos ADR 0060)", () => {
  it("passes every delivery rule of the conformance kit", async () => {
    // The outbox stamps new rows with the wall clock, so the scenarios start from it.
    const start = Date.now() + 1_000;
    const results = await checkDelivery({ app: "scalar", issuer: ISSUER, eventsUrl: EVENTS_URL, fresh: scalarPublisher, now: start });
    expect(results.map((r) => r.id)).toEqual([...DELIVERY_RULES]);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("never keeps a contact without its event: a failed outbox write rolls the contact back", async () => {
    const { db, client } = fresh();
    const outbox = client.admetosOutbox;
    (client as unknown as { admetosOutbox: unknown }).admetosOutbox = {
      ...outbox,
      createMany: async () => {
        throw new Error("connection lost");
      },
    };
    await expect(createContact(TENANT, { name: "Ada Lovelace", email: "ada@acme.invalid", company: "Acme" })).rejects.toThrow("connection lost");
    expect(db.t.contacts).toHaveLength(0);
    (client as unknown as { admetosOutbox: unknown }).admetosOutbox = outbox;
    await createContact(TENANT, { name: "Ada Lovelace", email: "ada@acme.invalid", company: "Acme" });
    expect(db.t.contacts).toHaveLength(1);
    expect(db.t.outbox.map((r) => (r.envelope as { type: string }).type)).toEqual(["com.admetos.scalar.contact.created"]);
  });
});
