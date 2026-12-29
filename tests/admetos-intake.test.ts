import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@/generated/prisma/client";
import { beforeEach, describe, expect, it } from "vitest";

import { sealSecret, secretAad, TokenCache, type BusConfig, type ConsumerConfig, type InboundEnvelope } from "@/lib/admetos/bus";
import {
  applyInboundEvent,
  CONSUMED_EVENT_TYPES,
  normalizeCompany,
  planContact,
  readIntake,
  sameIdentity,
  TELLME_RESPONSE_SUBMITTED,
} from "@/lib/admetos/intake";
import { cardChanged, drainOutbox, redriveDeadLetter, writeOutbox } from "@/lib/admetos/outbox";
import { buildEnvelope, idempotencyKey, type Envelope } from "@/lib/admetos/objects";
import { ensureSubscriptions, inspectSubscriptions, mappedOrgs } from "@/lib/admetos/subscriptions";

/**
 * A TellMe response becoming a Scalar contact, under the enrichment accuracy
 * rule: a respondent joins an existing contact only when the email matches
 * and nothing on record contradicts the name or the company. Everything else
 * is a new contact. Offline: Postgres is the in-memory fake below.
 */

const CFG: BusConfig = {
  eventsUrl: "https://events.admetos.test",
  issuer: "https://accounts.admetos.test",
  clientId: "scalar-web",
  clientSecret: "placeholder-client-secret",
};
const ORG = "org_acme12345";
const TENANT = "ws-acme";

// ── An in-memory model of the Prisma calls these modules make ──────────

// A loose row shape: the fake models only the Prisma calls under test.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Tables = Record<string, Row[]>;

const UNIQUE: Record<string, string[][]> = {
  admetosInboundEvent: [["orgId", "eventId"]],
  admetosLink: [["userId", "recordType", "rel", "urn"]],
  admetosOutbox: [["id"]],
  admetosSubscription: [["subscriptionId"]],
};

function matches(row: Row, where: Row = {}): boolean {
  for (const [k, cond] of Object.entries(where)) {
    if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
      // compound unique key, e.g. orgId_eventId: { orgId, eventId }
      if (k.includes("_") && !("equals" in cond) && !("lte" in cond)) {
        if (!matches(row, cond)) return false;
        continue;
      }
      if ("equals" in cond) {
        const a = String(row[k] ?? "");
        const b = String(cond.equals);
        if (cond.mode === "insensitive" ? a.toLowerCase() !== b.toLowerCase() : a !== b) return false;
        continue;
      }
      if ("lte" in cond) {
        if (!(row[k] <= cond.lte)) return false;
        continue;
      }
      if ("lt" in cond) {
        if (row[k] == null || !(row[k] < cond.lt)) return false;
        continue;
      }
      if ("not" in cond) {
        if ((row[k] ?? null) === cond.not) return false;
        continue;
      }
    }
    if ((row[k] ?? null) !== cond) return false;
  }
  return true;
}

function pick(row: Row, select?: Row): Row {
  if (!select) return { ...row };
  return Object.fromEntries(Object.keys(select).map((k) => [k, row[k] ?? null]));
}

class FakeDb {
  t: Tables = {
    contact: [],
    entity: [],
    admetosWorkspace: [],
    admetosInboundEvent: [],
    admetosLink: [],
    admetosOutbox: [],
    admetosSubscription: [],
  };
  /** The next create on this table throws, as a dropped connection would. */
  failCreate: string | null = null;
  private clock = Date.parse("2026-12-01T10:00:00.000Z");
  tick(): Date {
    this.clock += 1000;
    return new Date(this.clock);
  }

  private model(name: string) {
    const rows = () => this.t[name]!;
    const violates = (row: Row, except?: Row) =>
      (UNIQUE[name] ?? []).some((keys) => rows().some((r) => r !== except && keys.every((k) => r[k] === row[k])));
    return {
      findUnique: async ({ where, select }: Row) => {
        const r = rows().find((x) => matches(x, where));
        return r ? pick(r, select) : null;
      },
      findFirst: async ({ where, select }: Row) => {
        const r = rows().find((x) => matches(x, where));
        return r ? pick(r, select) : null;
      },
      findMany: async ({ where, select, take, orderBy }: Row = {}) => {
        let out = rows().filter((x) => matches(x, where));
        if (orderBy?.createdAt === "asc") out = [...out].sort((a, b) => a.createdAt - b.createdAt);
        return out.slice(0, take ?? out.length).map((r) => pick(r, select));
      },
      create: async ({ data, select }: Row) => {
        if (this.failCreate === name) throw new Error("connection lost");
        const now = this.tick();
        const row = { id: randomUUID(), createdAt: now, updatedAt: now, ...data };
        if (violates(row)) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        rows().push(row);
        return pick(row, select);
      },
      createMany: async ({ data, skipDuplicates }: Row) => {
        let count = 0;
        for (const d of data as Row[]) {
          const row = { attempts: 0, nextAttemptAt: new Date(0), publishedAt: null, droppedAt: null, createdAt: this.tick(), ...d };
          if (violates(row)) {
            if (skipDuplicates) continue;
            throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
          }
          rows().push(row);
          count++;
        }
        return { count };
      },
      update: async ({ where, data }: Row) => {
        const r = rows().find((x) => matches(x, where));
        if (!r) throw Object.assign(new Error("not found"), { code: "P2025" });
        Object.assign(r, data, "updatedAt" in r ? { updatedAt: data.updatedAt ?? this.tick() } : {});
        return { ...r };
      },
      updateMany: async ({ where, data }: Row) => {
        const hit = rows().filter((x) => matches(x, where));
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      },
      deleteMany: async ({ where }: Row) => {
        const before = rows().length;
        this.t[name] = rows().filter((x) => !matches(x, where));
        return { count: before - this.t[name]!.length };
      },
    };
  }

  get contact() { return this.model("contact"); }
  get entity() { return this.model("entity"); }
  get admetosWorkspace() { return this.model("admetosWorkspace"); }
  get admetosInboundEvent() { return this.model("admetosInboundEvent"); }
  get admetosLink() { return this.model("admetosLink"); }
  get admetosOutbox() { return this.model("admetosOutbox"); }
  get admetosSubscription() { return this.model("admetosSubscription"); }

  /** Interactive transactions roll back every table on a throw. */
  async $transaction<T>(fn: (tx: this) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.t);
    try {
      return await fn(this);
    } catch (e) {
      this.t = snapshot;
      throw e;
    }
  }

  get client(): PrismaClient {
    return this as unknown as PrismaClient;
  }
}

let db: FakeDb;
let n = 0;

beforeEach(() => {
  db = new FakeDb();
  db.t.admetosWorkspace!.push({ id: "m1", issuer: CFG.issuer, orgId: ORG, workspaceId: TENANT });
  n = 0;
});

function response(respondent: Row | undefined, over: Partial<InboundEnvelope> = {}): InboundEnvelope {
  n++;
  return {
    id: `EVT${n}`,
    type: TELLME_RESPONSE_SUBMITTED,
    orgid: ORG,
    subject: `urn:admetos:tellme:response:resp${n}`,
    data: {
      object: { is: "document", title: "Response to Customer intake" },
      links: [{ rel: "part_of", urn: "urn:admetos:tellme:form:f1", is: "document", title: "Customer intake" }],
      ...(respondent ? { respondent } : {}),
    },
    ...over,
  };
}

function contact(over: Row): Row {
  const row = { id: randomUUID(), userId: TENANT, name: null, email: null, company: null, entityId: null, source: null, tags: [], createdAt: db.tick(), updatedAt: db.tick(), ...over };
  db.t.contact!.push(row);
  return row;
}

// ── Pure rules ─────────────────────────────────────────────────────────

describe("reading a response.submitted event", () => {
  it("acts only on a TellMe response carrying a respondent with a valid email", () => {
    expect(readIntake(response(undefined))).toBeNull();
    expect(readIntake(response({ name: "Ada Lovelace" }))).toBeNull();
    expect(readIntake(response({ email: "not an email" }))).toBeNull();
    expect(readIntake(response({ email: "a@b.co" }, { type: "com.admetos.podium.call.ended" }))).toBeNull();
    expect(readIntake(response({ email: "a@b.co" }, { subject: "urn:admetos:operate:task:t1" }))).toBeNull();
    expect(readIntake(response({ email: " Ada@Acme.COM ", name: "  Ada   Lovelace ", company: "" }))).toEqual({
      responseUrn: "urn:admetos:tellme:response:resp6",
      responseTitle: "Response to Customer intake",
      respondent: { email: "ada@acme.com", name: "Ada Lovelace" },
    });
  });
});

describe("identity", () => {
  const r = { email: "ada@acme.com", name: "Ada Lovelace", company: "Acme" };

  it("case, accents, punctuation and company suffixes do not make two values different", () => {
    expect(sameIdentity({ id: "1", name: "ADA  lovelace", company: "Acme, Inc." }, r)).toBe(true);
    expect(sameIdentity({ id: "1", name: "Adá Lovelace", company: "acme llc" }, r)).toBe(true);
    expect(normalizeCompany("Acme Corporation")).toBe("acme");
  });

  it("a different name or company on record is a different person", () => {
    expect(sameIdentity({ id: "1", name: "Ada Byron", company: null }, r)).toBe(false);
    expect(sameIdentity({ id: "1", name: null, company: "Initech" }, r)).toBe(false);
  });

  it("missing values are not contradictions", () => {
    expect(sameIdentity({ id: "1", name: null, company: null }, r)).toBe(true);
    expect(sameIdentity({ id: "1", name: "Ada Lovelace", company: "Acme" }, { email: r.email })).toBe(true);
  });

  it("merges only with exactly one compatible candidate, filling only what is empty", () => {
    expect(planContact(r, [])).toEqual({ kind: "create", data: { email: r.email, name: r.name, company: r.company } });
    expect(planContact(r, [{ id: "1", name: "Ada Lovelace", company: null }])).toEqual({
      kind: "merge",
      contactId: "1",
      patch: { company: "Acme" },
    });
    expect(
      planContact(r, [
        { id: "1", name: "Ada Lovelace", company: null },
        { id: "2", name: null, company: "Acme" },
      ]).kind,
    ).toBe("create");
  });
});

// ── Applying it ────────────────────────────────────────────────────────

describe("applying a response to the workspace's contacts", () => {
  it("a same-name stranger with another email is never touched: a new contact is made", async () => {
    const stranger = contact({ name: "Ada Lovelace", email: "ada@other.example", company: "Acme" });
    const res = await applyInboundEvent(db.client, CFG, response({ email: "ada@acme.com", name: "Ada Lovelace", company: "Acme" }), TENANT);
    expect(res.status).toBe("created");
    expect(db.t.contact).toHaveLength(2);
    expect(db.t.contact!.find((c) => c.id === stranger.id)).toMatchObject({ email: "ada@other.example", updatedAt: stranger.updatedAt });
    const made = db.t.contact!.find((c) => c.id !== stranger.id)!;
    expect(made).toMatchObject({ userId: TENANT, email: "ada@acme.com", name: "Ada Lovelace", company: "Acme", source: "tellme" });
  });

  it("the same email under a conflicting name or company is a new contact, not a merge", async () => {
    contact({ name: "Grace Hopper", email: "shared@acme.com" });
    contact({ name: null, email: "team@acme.com", company: "Initech" });
    expect((await applyInboundEvent(db.client, CFG, response({ email: "shared@acme.com", name: "Ada Lovelace" }), TENANT)).status).toBe("created");
    expect((await applyInboundEvent(db.client, CFG, response({ email: "team@acme.com", company: "Acme" }), TENANT)).status).toBe("created");
    expect(db.t.contact).toHaveLength(4);
    expect(db.t.contact!.find((c) => c.email === "shared@acme.com" && c.name === "Grace Hopper")).toBeTruthy();
    expect(db.t.contact!.find((c) => c.email === "team@acme.com" && c.company === "Initech")).toBeTruthy();
  });

  it("a compatible match fills only empty fields and never overwrites", async () => {
    const known = contact({ name: "Ada Lovelace", email: "Ada@Acme.com", company: null });
    const res = await applyInboundEvent(db.client, CFG, response({ email: "ada@acme.com", name: "ADA LOVELACE", company: "Acme" }), TENANT);
    expect(res).toEqual({ status: "merged", contactId: known.id });
    expect(db.t.contact).toHaveLength(1);
    expect(db.t.contact![0]).toMatchObject({ name: "Ada Lovelace", email: "Ada@Acme.com", company: "Acme" });
  });

  it("another account's contact is never a candidate", async () => {
    contact({ userId: "someone-else", name: "Ada Lovelace", email: "ada@acme.com" });
    const res = await applyInboundEvent(db.client, CFG, response({ email: "ada@acme.com", name: "Ada Lovelace" }), TENANT);
    expect(res.status).toBe("created");
    expect(db.t.contact!.filter((c) => c.userId === TENANT)).toHaveLength(1);
  });

  it("links the contact from the response, and its contact.created event carries that link", async () => {
    const res = await applyInboundEvent(db.client, CFG, response({ email: "ada@acme.com", name: "Ada Lovelace" }), TENANT);
    if (res.status !== "created") throw new Error(res.status);
    expect(db.t.admetosLink).toEqual([
      expect.objectContaining({
        userId: TENANT,
        recordType: "contact",
        recordId: res.contactId,
        rel: "from",
        urn: "urn:admetos:tellme:response:resp1",
        is: "document",
        title: "Response to Customer intake",
      }),
    ]);
    expect(db.t.admetosOutbox).toHaveLength(1);
    const env = db.t.admetosOutbox![0]!.envelope;
    expect(env).toMatchObject({
      type: "com.admetos.scalar.contact.created",
      subject: `urn:admetos:scalar:contact:${res.contactId}`,
      orgid: ORG,
      // The response event started its chain: it is the cause and the origin, and this is one hop on.
      causationid: "EVT1",
      correlationid: "EVT1",
      hopcount: 1,
      data: {
        object: { is: "person", title: "Ada Lovelace", email: "ada@acme.com" },
        links: [{ rel: "from", urn: "urn:admetos:tellme:response:resp1", is: "document", title: "Response to Customer intake" }],
      },
    });
  });

  it("a redelivered event changes nothing", async () => {
    const e = response({ email: "ada@acme.com" });
    expect((await applyInboundEvent(db.client, CFG, e, TENANT)).status).toBe("created");
    expect(await applyInboundEvent(db.client, CFG, e, TENANT)).toEqual({ status: "duplicate" });
    expect(db.t.contact).toHaveLength(1);
    expect(db.t.admetosOutbox).toHaveLength(1);
  });

  it("the same response under a new event id is still one contact (dedupe by response URN)", async () => {
    const first = response({ email: "ada@acme.com" });
    await applyInboundEvent(db.client, CFG, first, TENANT);
    const again = { ...first, id: "EVT-republished" };
    expect(await applyInboundEvent(db.client, CFG, again, TENANT)).toEqual({ status: "duplicate" });
    expect(db.t.contact).toHaveLength(1);
    expect(db.t.admetosLink).toHaveLength(1);
  });

  it("a response without a respondent is acknowledged and remembered, nothing else", async () => {
    expect(await applyInboundEvent(db.client, CFG, response(undefined), TENANT)).toEqual({ status: "ignored" });
    expect(db.t.contact).toHaveLength(0);
    expect(db.t.admetosInboundEvent).toHaveLength(1);
  });

  it("a failure rolls back the dedupe row with the effect, so a retry applies it", async () => {
    const e = response({ email: "ada@acme.com" });
    db.failCreate = "admetosLink";
    await expect(applyInboundEvent(db.client, CFG, e, TENANT)).rejects.toThrow("connection lost");
    expect(db.t.admetosInboundEvent).toHaveLength(0);
    expect(db.t.contact).toHaveLength(0);
    db.failCreate = null;
    expect((await applyInboundEvent(db.client, CFG, e, TENANT)).status).toBe("created");
  });
});

// ── The outbox ─────────────────────────────────────────────────────────

describe("the outbox", () => {
  it("publishes only when a card field changed", () => {
    const base = { name: "Ada", email: "a@b.co", company: null, entityId: null };
    expect(cardChanged(base, { ...base })).toBe(false);
    expect(cardChanged(base, { ...base, company: "Acme" })).toBe(true);
    expect(cardChanged(base, { ...base, entityId: "e1" })).toBe(true);
  });

  async function queue(id: string) {
    await writeOutbox(
      db.client,
      buildEnvelope({ name: "contact.created", kind: "contact", recordId: id, at: db.tick(), orgId: ORG, data: { object: {}, links: [] } }),
    );
  }

  function bus(answers: (number | { status: number; body: unknown })[]) {
    const sent: string[] = [];
    const f: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/oauth2/token")) return Response.json({ access_token: "tok", expires_in: 600 });
      sent.push(String(init?.body));
      const next = answers.shift() ?? 202;
      return typeof next === "number" ? new Response(null, { status: next }) : Response.json(next.body, { status: next.status });
    };
    return { sent, deps: { fetch: f, now: () => 0, cache: new TokenCache() } };
  }

  it("writing the same envelope twice is one row", async () => {
    const env = buildEnvelope({ name: "contact.created", kind: "contact", recordId: "c1", at: new Date(0), orgId: ORG, data: {} });
    await writeOutbox(db.client, env);
    await writeOutbox(db.client, env);
    expect(db.t.admetosOutbox).toHaveLength(1);
  });

  it("publishes due rows, retries outages later, and drops refusals", async () => {
    await queue("c1");
    await queue("c2");
    await queue("c3");
    const b = bus([202, 503, 400]);
    const now = new Date("2026-12-02T00:00:00Z");
    expect(await drainOutbox(db.client, { cfg: CFG, deps: b.deps, now })).toEqual({ published: 1, retried: 1, dropped: 1 });
    const [a, r, d] = db.t.admetosOutbox!;
    expect(a!.publishedAt).toBeInstanceOf(Date);
    expect(r).toMatchObject({ attempts: 1, publishedAt: null, droppedAt: null, nextAttemptAt: new Date(now.getTime() + 30_000) });
    expect(d!.droppedAt).toBeInstanceOf(Date);
    // Not yet due: nothing is sent.
    expect(await drainOutbox(db.client, { cfg: CFG, deps: bus([]).deps, now })).toEqual({ published: 0, retried: 0, dropped: 0 });
    const later = new Date(now.getTime() + 31_000);
    expect(await drainOutbox(db.client, { cfg: CFG, deps: bus([202]).deps, now: later })).toEqual({ published: 1, retried: 0, dropped: 0 });
  });

  it("gives up after the last attempt and keeps a dead letter an operator can redrive", async () => {
    await queue("c1");
    let now = new Date("2026-12-02T00:00:00Z");
    for (let i = 0; i < 7; i++) {
      expect((await drainOutbox(db.client, { cfg: CFG, deps: bus([503]).deps, now })).retried).toBe(1);
      now = new Date(now.getTime() + 60 * 60_000);
    }
    expect((await drainOutbox(db.client, { cfg: CFG, deps: bus([503]).deps, now })).dropped).toBe(1);
    const [row] = db.t.admetosOutbox!;
    expect(row).toMatchObject({ attempts: 8, lastError: "bus HTTP 503", claimId: null });
    expect(await redriveDeadLetter(db.client, row!.id, now)).toBe(true);
    expect(row).toMatchObject({ droppedAt: null, attempts: 0, redrivenAt: now });
    expect(await drainOutbox(db.client, { cfg: CFG, deps: bus([202]).deps, now })).toMatchObject({ published: 1 });
    expect(await redriveDeadLetter(db.client, row!.id, now)).toBe(false);
  });

  const sentEvents = (sent: string[]) => sent.map((b) => (JSON.parse(b) as { events: Envelope[] }).events[0]!);

  it("sends the same idempotency key on every retry, derived from the record and the event id", async () => {
    await queue("c1");
    let now = new Date("2026-12-02T00:00:00Z");
    const b = bus([503, 503, 202]);
    for (let i = 0; i < 3; i++) {
      await drainOutbox(db.client, { cfg: CFG, deps: b.deps, now });
      now = new Date(now.getTime() + 60 * 60_000);
    }
    const events = sentEvents(b.sent);
    expect(events).toHaveLength(3);
    expect(new Set(events.map((e) => e.idempotencykey)).size).toBe(1);
    expect(events[0]!.idempotencykey).toBe(idempotencyKey(events[0]!.type, events[0]!.subject, events[0]!.id));
    expect(events[0]!.idempotencykey).toMatch(/^scalar_[0-9a-f]{40}$/);
    // Another record, another key. Scalar's own writes start a chain: no cause.
    const other = buildEnvelope({ name: "contact.created", kind: "contact", recordId: "c2", at: new Date(0), orgId: ORG, data: {} });
    expect(other.idempotencykey).not.toBe(events[0]!.idempotencykey);
    expect(events[0]!.causationid).toBeUndefined();
  });

  it("gives a row queued before keys existed the same derived key on every attempt", async () => {
    const { idempotencykey, ...legacy } = buildEnvelope({ name: "contact.created", kind: "contact", recordId: "c9", at: new Date(0), orgId: ORG, data: {} });
    await writeOutbox(db.client, legacy);
    const b = bus([503, 202]);
    await drainOutbox(db.client, { cfg: CFG, deps: b.deps, now: new Date("2026-12-02T00:00:00Z") });
    await drainOutbox(db.client, { cfg: CFG, deps: b.deps, now: new Date("2026-12-02T01:00:00Z") });
    expect(sentEvents(b.sent).map((e) => e.idempotencykey)).toEqual([idempotencykey, idempotencykey]);
  });

  it("publishes a contact made from a TellMe response with that event's id as its cause", async () => {
    const e = response({ email: "ada@acme.com", name: "Ada Lovelace" });
    expect((await applyInboundEvent(db.client, CFG, e, TENANT)).status).toBe("created");
    const b = bus([202]);
    expect(await drainOutbox(db.client, { cfg: CFG, deps: b.deps, now: new Date("2026-12-02T00:00:00Z") })).toMatchObject({ published: 1 });
    const [sent] = sentEvents(b.sent);
    expect(sent).toMatchObject({ type: "com.admetos.scalar.contact.created", causationid: e.id });
    expect(sent!.idempotencykey).toMatch(/^scalar_/);
  });

  it("drops a hop, cycle or unlinked budget refusal after one try, and retries a plain rate limit", async () => {
    for (const id of ["c1", "c2", "c3", "c4"]) await queue(id);
    const b = bus([
      { status: 422, body: { error: "too deep", code: "hop_limit", index: 0 } },
      { status: 422, body: { error: "loop", code: "cycle", index: 0 } },
      { status: 429, body: { error: "over budget", code: "unlinked_budget", index: 0, retryAfter: 60 } },
      { status: 429, body: { error: "slow down" } },
    ]);
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void lines.push(String(args[0]));
    const now = new Date("2026-12-02T00:00:00Z");
    try {
      expect(await drainOutbox(db.client, { cfg: CFG, deps: b.deps, now })).toEqual({ published: 0, retried: 1, dropped: 3 });
    } finally {
      console.warn = warn;
    }
    const rows = db.t.admetosOutbox!;
    expect(rows.slice(0, 3).map((r) => r.lastError)).toEqual(["bus HTTP 422 hop_limit", "bus HTTP 422 cycle", "bus HTTP 429 unlinked_budget"]);
    expect(rows[3]).toMatchObject({ droppedAt: null, attempts: 1 });
    const dropped = lines.filter((l) => l.startsWith("[admetos] dropped"));
    expect(dropped).toHaveLength(3);
    for (const l of dropped) expect(l).toMatch(/trace=[0-9a-f]{32}/);
    // Only the rate-limited row comes back.
    const again = bus([202]);
    expect(await drainOutbox(db.client, { cfg: CFG, deps: again.deps, now: new Date(now.getTime() + 60 * 60_000) })).toEqual({ published: 1, retried: 0, dropped: 0 });
    expect(sentEvents(again.sent).map((e) => e.subject)).toEqual(["urn:admetos:scalar:contact:c4"]);
  });

  it("does nothing when the bus is not configured", async () => {
    await queue("c1");
    expect(await drainOutbox(db.client, { cfg: null })).toEqual({ published: 0, retried: 0, dropped: 0 });
  });
});

// ── Subscriptions ──────────────────────────────────────────────────────

describe("subscriptions", () => {
  const CONSUMER: ConsumerConfig = { ...CFG, secretKey: Buffer.alloc(32, 5) };
  const ENDPOINT = "https://www.tryscalar.xyz/api/webhooks/admetos";
  const SUBS = CONSUMED_EVENT_TYPES.map((_, i) => `sub_${i + 1}`);

  function remoteBus(initial: { id: string; filter: string; endpoint: string }[]) {
    const remote = [...initial];
    const calls: string[] = [];
    let next = 1;
    const f: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      if (url.pathname === "/oauth2/token") {
        expect(new URLSearchParams(String(init?.body)).get("scope")).toBe("events:subscribe");
        return Response.json({ access_token: "tok", expires_in: 600 });
      }
      calls.push(`${method} ${url.pathname}`);
      if (method === "GET") return Response.json({subscriptions:remote.map(s=>({
        status:"active",lag:{held:0,inFlight:0},...s
      }))});
      if (method === "POST") {
        const body = JSON.parse(String(init?.body));
        const sub = { id: `sub_${next++}`, ...body };
        remote.push(sub);
        return Response.json({ ...sub, secret: `whsec_${sub.id}` }, { status: 201 });
      }
      const id = decodeURIComponent(url.pathname.split("/").pop()!);
      remote.splice(remote.findIndex((s) => s.id === id), 1);
      return new Response(null, { status: 204 });
    };
    return { remote, calls, deps: { fetch: f, now: () => 0, cache: new TokenCache() } };
  }

  it("does not renew a subscription for a withdrawn workspace", async () => {
    db.t.admetosWorkspace!.push(
      { orgId: "org_terminated", issuer: CONSUMER.issuer, endedAt: new Date() },
      { orgId: "org_unrelated", issuer: "https://another.test", endedAt: null },
    );
    expect(await mappedOrgs(db.client, CONSUMER)).toEqual([ORG]);
  });

  it("creates one subscription per consumed type and keeps its secret sealed", async () => {
    const b = remoteBus([]);
    const res = await ensureSubscriptions(db.client, CONSUMER, ORG, { deps: b.deps, endpoint: ENDPOINT });
    expect(res).toEqual({ ok: true, kept: [], created: SUBS, removed: [] });
    expect(b.remote).toEqual(CONSUMED_EVENT_TYPES.map((filter, i) => ({ id: `sub_${i + 1}`, filter, endpoint: ENDPOINT })));
    const row = db.t.admetosSubscription![0]!;
    expect(row.sealedSecret).not.toContain("whsec_sub_1");
  });

  it("is idempotent, and replaces a subscription whose secret it does not hold", async () => {
    const b = remoteBus([{ id: "sub_lost", filter: TELLME_RESPONSE_SUBMITTED, endpoint: ENDPOINT }]);
    const first = await ensureSubscriptions(db.client, CONSUMER, ORG, { deps: b.deps, endpoint: ENDPOINT });
    expect(first).toEqual({ ok: true, kept: [], created: SUBS, removed: ["sub_lost"] });
    expect(b.calls.indexOf("POST /v1/subscriptions")).toBeLessThan(b.calls.indexOf("DELETE /v1/subscriptions/sub_lost"));
    const again = await ensureSubscriptions(db.client, CONSUMER, ORG, { deps: b.deps, endpoint: ENDPOINT });
    expect(again).toEqual({ ok: true, kept: SUBS, created: [], removed: [] });
    expect(b.remote).toHaveLength(CONSUMED_EVENT_TYPES.length);
  });

  it("checks active matches without sending remote rows, customer URLs or keys to the browser",async()=>{
    const b=remoteBus([]);
    const opts={deps:b.deps,endpoint:ENDPOINT};
    await ensureSubscriptions(db.client,CONSUMER,ORG,opts);
    b.calls.length=0;
    Object.assign(b.remote[0]!,{status:"paused",lag:{held:8,inFlight:1}});
    Object.assign(b.remote[1]!,{status:"disabled",consecutiveFailures:5});
    Object.assign(b.remote[2]!,{endpoint:"https://other.private.invalid"});
    const report=await inspectSubscriptions(CONSUMER,ORG,()=>db.client.admetosSubscription.findMany({where:{orgId:ORG}}),opts);
    expect(report).toEqual({required:SUBS.length, active:SUBS.length-3,paused:1,disabled:1,unmatched:1,
      repeated:0,held:8,inFlight:1,failing:1});
    expect(b.calls).toEqual(["GET /v1/subscriptions"]);
    expect(await ensureSubscriptions(db.client,CONSUMER,ORG,opts)).toMatchObject({ok:false});
    expect(b.calls).toEqual(["GET /v1/subscriptions","GET /v1/subscriptions"]);
    expect(db.t.admetosSubscription!).toHaveLength(SUBS.length);
  });

  it("stops for key rotation, a foreign target or a quiet watch without changing it",async()=>{
    const b=remoteBus([]);
    const opts={deps:b.deps,endpoint:ENDPOINT};
    await ensureSubscriptions(db.client,CONSUMER,ORG,opts);
    b.calls.length=0;
    const rotated={...CONSUMER,secretKey:Buffer.alloc(32,9)};
    expect(await ensureSubscriptions(db.client,rotated,ORG,opts)).toMatchObject({ok:false});
    Object.assign(b.remote[0]!,{quiet:{after_seconds:300}});
    b.remote.push({id:"sub_else",filter:TELLME_RESPONSE_SUBMITTED,endpoint:"https://other.invalid"});
    expect(await ensureSubscriptions(db.client,CONSUMER,ORG,opts)).toMatchObject({ok:false});
    expect(b.calls).toEqual(["GET /v1/subscriptions","GET /v1/subscriptions"]);
    expect(db.t.admetosSubscription!).toHaveLength(SUBS.length);
  });

  it("keeps the previous delivery path until a confirmed replacement and an empty queue",async()=>{
    const b=remoteBus([]);
    const opts={deps:b.deps,endpoint:ENDPOINT};
    await ensureSubscriptions(db.client,CONSUMER,ORG,opts);
    Object.assign(b.remote[0]!,{lag:{held:0,inFlight:1}});
    b.calls.length=0;
    const moved={...opts,endpoint:"https://new.invalid"};
    expect(await ensureSubscriptions(db.client,CONSUMER,ORG,moved)).toMatchObject({ok:false});
    expect(b.calls).not.toContain("DELETE /v1/subscriptions/sub_1");
    expect(b.remote).toHaveLength(SUBS.length+1);
    Object.assign(b.remote[0]!,{lag:{held:0,inFlight:0}});
    expect(await ensureSubscriptions(db.client,CONSUMER,ORG,moved)).toMatchObject({ok:true,created:[],removed:["sub_1"]});
    expect(b.remote).toHaveLength(SUBS.length);
  });

  it("does not treat a malformed listing or failed replacement as permission to unsubscribe",async()=>{
    const b=remoteBus([]);
    const opts={deps:b.deps,endpoint:ENDPOINT};
    await ensureSubscriptions(db.client,CONSUMER,ORG,opts);
    b.calls.length=0;
    const deps={...b.deps,fetch:async()=>Response.json({})};
    expect(await ensureSubscriptions(db.client,CONSUMER,ORG,{...opts,deps})).toMatchObject({ok:false});
    const noCreate:typeof fetch=(url,init)=>init?.method==="POST"?Promise.resolve(new Response(null,{status:403})):b.deps.fetch(url,init);
    const changed={endpoint:"https://new.invalid",deps:{...b.deps,fetch:noCreate}};
    expect(await ensureSubscriptions(db.client,CONSUMER,ORG,changed)).toMatchObject({ok:false});
    expect(db.t.admetosSubscription!).toHaveLength(SUBS.length);
    expect(b.calls).toEqual(["GET /v1/subscriptions"]);
  });

  it("forgets rows for subscriptions the bus no longer lists", async () => {
    db.t.admetosSubscription!.push({
      id: "x",
      orgId: ORG,
      subscriptionId: "sub_gone",
      filter: TELLME_RESPONSE_SUBMITTED,
      endpoint: ENDPOINT,
      sealedSecret: sealSecret(CONSUMER.secretKey, "s", secretAad(ORG, "sub_gone")),
    });
    const b = remoteBus([]);
    const res = await ensureSubscriptions(db.client, CONSUMER, ORG, { deps: b.deps, endpoint: ENDPOINT });
    expect(res).toMatchObject({ ok: true, created: SUBS, removed: ["sub_gone"] });
    expect(db.t.admetosSubscription!.map((s) => s.subscriptionId)).toEqual(SUBS);
  });
});
