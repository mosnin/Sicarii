import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  busEventId,
  buildEnvelope,
  companyCard,
  contactCard,
  contactEventData,
  dealEventData,
  dealState,
  formatUrn,
  LINK_RELATIONS,
  MAX_LINKS,
  OBJECT_URN_PATTERN,
  openUrl,
  parseUrn,
  SCALAR_EVENT_TYPES,
  SCALAR_OBJECTS,
  UNIVERSAL_KINDS,
} from "@/lib/admetos/objects";
import {
  busConfig,
  checkSignature,
  consumerConfig,
  openSecret,
  parseEnvelope,
  publish,
  sealSecret,
  secretAad,
  signWebhook,
  TokenCache,
  type BusConfig,
} from "@/lib/admetos/bus";
import { EVENTS_WEBHOOK_PATH, webhookEndpoint } from "@/lib/admetos/subscriptions";
import { parseTraceparent } from "@/lib/admetos/trace";

/**
 * Scalar's names, cards and events in the Admetos shared model, and the bus
 * plumbing under them. Offline: the bus is a fake fetch.
 */

const ROOT = path.resolve(__dirname, "..");
const CONTRACTS = path.resolve(ROOT, "../Admetos/platform/packages/contracts/src");
const manifest = JSON.parse(readFileSync(path.join(ROOT, "public/.well-known/admetos-app.json"), "utf8"));

const CFG: BusConfig = {
  eventsUrl: "https://events.admetos.test",
  issuer: "https://accounts.admetos.test",
  clientId: "scalar-web",
  clientSecret: "placeholder-client-secret",
};

describe("the copy of the contract", () => {
  // The platform repo sits beside this one in a full checkout; CI without it
  // still runs everything below against the copied values.
  const hasContracts = existsSync(path.join(CONTRACTS, "objects.ts"));

  it.runIf(hasContracts)("matches UNIVERSAL_KINDS, LINK_RELATIONS, MAX_LINKS and the URN pattern", () => {
    const src = readFileSync(path.join(CONTRACTS, "objects.ts"), "utf8");
    const list = (name: string) => {
      const m = new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(src);
      return m ? [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]) : null;
    };
    expect(list("UNIVERSAL_KINDS")).toEqual([...UNIVERSAL_KINDS]);
    expect(list("LINK_RELATIONS")).toEqual([...LINK_RELATIONS]);
    expect(src).toContain(`MAX_LINKS = ${MAX_LINKS}`);
    expect(src).toContain(OBJECT_URN_PATTERN.source);
  });

  it("knows organization as a universal kind", () => {
    expect(UNIVERSAL_KINDS).toContain("organization");
  });
});

describe("objects", () => {
  it("the manifest declares exactly SCALAR_OBJECTS, each url https with one {id} on the homepage host", () => {
    expect(manifest.objects).toEqual(SCALAR_OBJECTS);
    const host = new URL(manifest.homepage).host;
    for (const o of manifest.objects) {
      expect(o.url.startsWith("https://")).toBe(true);
      expect(o.url.split("{id}")).toHaveLength(2);
      expect(new URL(o.url.replace("{id}", "x")).host).toBe(host);
      expect(UNIVERSAL_KINDS).toContain(o.is);
    }
  });

  it("maps contact, company, deal, conversation and claim to person, organization, work, thread and claim", () => {
    expect(Object.fromEntries(SCALAR_OBJECTS.map((o) => [o.kind, o.is]))).toEqual({
      contact: "person",
      company: "organization",
      deal: "work",
      conversation: "thread",
      claim: "claim",
    });
  });

  it("publishes exactly its five event types, with the scopes the bus needs", () => {
    expect(manifest.events.publishes.map((p: { type: string }) => p.type)).toEqual(Object.values(SCALAR_EVENT_TYPES));
    expect(manifest.auth.scopes).toEqual(expect.arrayContaining(["events:publish", "events:subscribe"]));
  });

  it("formats and parses URNs, refusing ids the pattern does not allow", () => {
    const urn = formatUrn("contact", "3f1c2d4e-0000-4000-8000-000000000001");
    expect(urn).toBe("urn:admetos:scalar:contact:3f1c2d4e-0000-4000-8000-000000000001");
    expect(parseUrn(urn)).toEqual({ app: "scalar", kind: "contact", id: "3f1c2d4e-0000-4000-8000-000000000001" });
    expect(() => formatUrn("contact", "has space")).toThrow();
    expect(parseUrn("urn:admetos:scalar:contact:")).toBeNull();
  });

  it("opens another app's record through the resolver, never its own URL", () => {
    expect(openUrl("urn:admetos:tellme:response:r1", "https://accounts.admetos.test/")).toBe(
      "https://accounts.admetos.test/l/urn:admetos:tellme:response:r1",
    );
  });
});

describe("cards", () => {
  const entity = { id: "ent_1", name: "Acme Inc" };

  it("a contact is a person pointing at its company's organization Ref", () => {
    expect(contactCard({ id: "c1", name: "Ada Lovelace", email: "ADA@acme.com", company: "Acme", entity })).toEqual({
      is: "person",
      title: "Ada Lovelace",
      email: "ada@acme.com",
      org: "Acme Inc",
      organization: { urn: "urn:admetos:scalar:company:ent_1", is: "organization", title: "Acme Inc" },
    });
  });

  it("a contact without a company carries no organization, and a malformed email is left out", () => {
    const card = contactCard({ id: "c1", name: null, email: "not-an-email", company: null });
    expect(card).toEqual({ is: "person", title: "not-an-email" });
  });

  it("a company is an organization with its domain", () => {
    expect(companyCard({ name: "Acme", domain: "ACME.com" })).toEqual({ is: "organization", title: "Acme", domain: "acme.com" });
  });

  it("contact event data links part_of the company and carries stored links, nothing else", () => {
    const data = contactEventData(
      { id: "c1", name: "Ada", email: "ada@acme.com", company: null, entity },
      [
        { rel: "from", urn: "urn:admetos:tellme:response:r1", is: "document", title: "Response to Intake" },
        { rel: "bogus", urn: "urn:admetos:tellme:response:r2", is: null, title: null },
      ],
    );
    expect(data).toEqual({
      object: expect.objectContaining({ is: "person", title: "Ada" }),
      links: [
        { rel: "part_of", urn: "urn:admetos:scalar:company:ent_1", is: "organization", title: "Acme Inc" },
        { rel: "from", urn: "urn:admetos:tellme:response:r1", is: "document", title: "Response to Intake" },
      ],
    });
    expect(Object.keys(data)).toEqual(["object", "links"]);
  });

  it("deal states follow the stage", () => {
    expect(dealState("WON")).toBe("done");
    expect(dealState("LOST")).toBe("canceled");
    expect(dealState("NEW")).toBe("open");
    expect(dealState("ENGAGING")).toBe("active");
  });

  const deal = {
    id: "d1",
    stage: "WON" as const,
    amount: 125000,
    currency: "USD",
    pipeline: { name: "Q3 outbound" },
    contact: { id: "c1", name: "Ada", email: "ada@acme.com", company: null, entity },
  };

  it("deal.won carries amount in minor units and currency beside object and links", () => {
    expect(dealEventData(deal)).toEqual({
      object: { is: "work", title: "Ada in Q3 outbound", state: "done" },
      links: [
        { rel: "about", urn: "urn:admetos:scalar:contact:c1", is: "person", title: "Ada" },
        { rel: "about", urn: "urn:admetos:scalar:company:ent_1", is: "organization", title: "Acme Inc" },
      ],
      amount: 125000,
      currency: "USD",
    });
  });

  it("an unrecorded or malformed value is null on both, so unknown never reads as zero", () => {
    expect(dealEventData({ ...deal, amount: null, currency: null })).toMatchObject({ amount: null, currency: null });
    expect(dealEventData({ ...deal, amount: 12.5 })).toMatchObject({ amount: null, currency: null });
    expect(dealEventData({ ...deal, currency: "usd" })).toMatchObject({ amount: null, currency: null });
    expect(dealEventData({ ...deal, stage: "LOST", amount: 0 })).toMatchObject({ amount: 0, currency: "USD" });
  });
});

describe("envelopes", () => {
  const at = new Date("2026-12-01T10:00:00.000Z");

  it("ids are ULID-shaped, deterministic per record and change, and differ across changes", () => {
    const a = busEventId(at, "t", "c1", at.toISOString());
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(busEventId(at, "t", "c1", at.toISOString())).toBe(a);
    const later = new Date(at.getTime() + 1000);
    expect(busEventId(later, "t", "c1", later.toISOString())).not.toBe(a);
    expect(busEventId(at, "t", "c2", at.toISOString())).not.toBe(a);
  });

  it("subject is the record's URN; the actor is the system", () => {
    const env = buildEnvelope({ name: "deal.won", kind: "deal", recordId: "d1", at, orgId: "org_1", data: {} });
    expect(env).toMatchObject({
      specversion: "1.0",
      type: "com.admetos.scalar.deal.won",
      subject: "urn:admetos:scalar:deal:d1",
      orgid: "org_1",
      actortype: "system",
      actorid: "scalar",
      time: at.toISOString(),
    });
    // Nothing caused it: it starts a chain.
    expect(env).not.toHaveProperty("causationid");
    expect(env).not.toHaveProperty("correlationid");
    expect(env).not.toHaveProperty("hopcount");
  });

  it("a reaction names its cause, keeps the chain's origin and goes one hop deeper", () => {
    const build = (cause: { id: string; correlationid?: string; hopcount?: number }) =>
      buildEnvelope({ name: "contact.created", kind: "contact", recordId: "c1", at, orgId: "org_1", data: {}, cause });
    // The cause started its chain: it is the origin, and this is the first hop.
    expect(build({ id: "evt_origin" })).toMatchObject({ causationid: "evt_origin", correlationid: "evt_origin", hopcount: 1 });
    // The cause is itself a reaction, two hops from its origin.
    expect(build({ id: "evt_relay", correlationid: "evt_origin", hopcount: 2 })).toMatchObject({
      causationid: "evt_relay",
      correlationid: "evt_origin",
      hopcount: 3,
    });
  });
});

describe("the bus", () => {
  it("is off unless every setting is present, and consuming needs a 32-byte key", () => {
    expect(busConfig({})).toBeNull();
    const env = {
      ADMETOS_EVENTS_URL: CFG.eventsUrl,
      ADMETOS_ISSUER: CFG.issuer,
      ADMETOS_CLIENT_ID: CFG.clientId,
      ADMETOS_CLIENT_SECRET: CFG.clientSecret,
    };
    expect(busConfig(env)).toEqual(CFG);
    expect(busConfig({ ...env, ADMETOS_EVENTS_URL: "http://events.example.com" })).toBeNull();
    expect(consumerConfig(env)).toBeNull();
    expect(consumerConfig({ ...env, ADMETOS_WEBHOOK_SECRET_KEY: Buffer.alloc(16).toString("base64") })).toBeNull();
    expect(consumerConfig({ ...env, ADMETOS_WEBHOOK_SECRET_KEY: Buffer.alloc(32, 7).toString("base64") })?.secretKey).toHaveLength(32);
  });

  it("delivers to the webhook route under /api/webhooks, which the proxy leaves public", () => {
    expect(EVENTS_WEBHOOK_PATH).toBe("/api/webhooks/admetos");
    expect(webhookEndpoint({ NEXT_PUBLIC_APP_URL: "https://tryscalar.xyz/x" })).toBe("https://tryscalar.xyz/api/webhooks/admetos");
    expect(webhookEndpoint({ ADMETOS_EVENTS_WEBHOOK_URL: "https://hooks.example.com/a" })).toBe("https://hooks.example.com/a");
  });

  function fakeBus(answers: { token?: number; publish?: number[] } = {}) {
    const calls: { url: string; body: string; auth: string | null; traceparent: string | null }[] = [];
    const publishes = [...(answers.publish ?? [202])];
    const f: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, body: String(init?.body ?? ""), auth: headers.get("authorization"), traceparent: headers.get("traceparent") });
      if (url.endsWith("/oauth2/token")) {
        const status = answers.token ?? 200;
        return status === 200
          ? Response.json({ access_token: "tok-1", expires_in: 600 })
          : Response.json({ error: "invalid_grant" }, { status });
      }
      return new Response(null, { status: publishes.shift() ?? 202 });
    };
    return { calls, deps: { fetch: f, now: () => 1_000_000, cache: new TokenCache() } };
  }

  it("publishes with a per-org machine token and caches it", async () => {
    const bus = fakeBus({ publish: [202, 202] });
    const env = { orgid: "org_1", id: "E1" };
    expect(await publish(env, CFG, bus.deps)).toEqual({ kind: "ok" });
    expect(await publish(env, CFG, bus.deps)).toEqual({ kind: "ok" });
    const tokenCalls = bus.calls.filter((c) => c.url.endsWith("/oauth2/token"));
    expect(tokenCalls).toHaveLength(1);
    const form = new URLSearchParams(tokenCalls[0]!.body);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "client_credentials",
      org: "org_1",
      resource: "urn:admetos:events",
      scope: "events:publish",
    });
    const sent = bus.calls.find((c) => c.url === `${CFG.eventsUrl}/v1/events`)!;
    expect(sent.auth).toBe("Bearer tok-1");
    expect(JSON.parse(sent.body)).toEqual({ events: [env] });
  });

  it("retries outages and drops refusals", async () => {
    expect((await publish({ orgid: "o" }, CFG, fakeBus({ publish: [503] }).deps)).kind).toBe("retry");
    expect((await publish({ orgid: "o" }, CFG, fakeBus({ publish: [400] }).deps)).kind).toBe("dropped");
    expect((await publish({ orgid: "o" }, CFG, fakeBus({ token: 400 }).deps)).kind).toBe("dropped");
    expect((await publish({ orgid: "o" }, CFG, fakeBus({ token: 502 }).deps)).kind).toBe("retry");
  });

  it("continues the envelope's trace on the token mint and the publish, each a new span", async () => {
    const bus = fakeBus();
    const inbound = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    expect(await publish({ orgid: "org_t", traceparent: inbound }, CFG, bus.deps)).toEqual({ kind: "ok" });
    expect(bus.calls.map((c) => c.url)).toEqual([`${CFG.issuer}/oauth2/token`, `${CFG.eventsUrl}/v1/events`]);
    const spans = new Set<string>();
    for (const c of bus.calls) {
      expect(parseTraceparent(c.traceparent)?.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
      spans.add(c.traceparent!.split("-")[2]!);
    }
    expect(spans.has("00f067aa0ba902b7")).toBe(false);
    expect(spans.size).toBe(2);
  });

  it("seals secrets bound to their org and subscription", () => {
    const key = Buffer.alloc(32, 9);
    const sealed = sealSecret(key, "whsec_placeholder", secretAad("org_1", "sub_1"));
    expect(sealed).not.toContain("whsec_placeholder");
    expect(openSecret(key, sealed, secretAad("org_1", "sub_1"))).toBe("whsec_placeholder");
    expect(openSecret(key, sealed, secretAad("org_2", "sub_1"))).toBeNull();
    expect(openSecret(Buffer.alloc(32, 1), sealed, secretAad("org_1", "sub_1"))).toBeNull();
  });

  it("verifies signatures in constant time within five minutes", () => {
    const body = JSON.stringify({ specversion: "1.0", id: "E1", type: "t", orgid: "org_1", data: {} });
    const now = 1_800_000_000;
    const header = signWebhook("s1", body, now);
    expect(checkSignature(["other", "s1"], body, header, now)).toBe("ok");
    expect(checkSignature(["s1"], `${body} `, header, now)).toBe("bad");
    expect(checkSignature(["s2"], body, header, now)).toBe("bad");
    expect(checkSignature(["s1"], body, header, now + 301)).toBe("stale");
    expect(checkSignature(["s1"], body, null, now)).toBe("missing");
    expect(checkSignature(["s1"], body, "t=1,v1=zz", now)).toBe("malformed");
  });

  it("parses only CloudEvents 1.0 envelopes with an id, type and org", () => {
    expect(parseEnvelope("{")).toBeNull();
    expect(parseEnvelope(JSON.stringify({ specversion: "0.3", id: "a", type: "t", orgid: "o" }))).toBeNull();
    expect(parseEnvelope(JSON.stringify({ specversion: "1.0", id: "a", type: "t", orgid: "o", subject: "s" }))).toEqual({
      id: "a",
      type: "t",
      orgid: "o",
      subject: "s",
      data: {},
    });
  });
});
