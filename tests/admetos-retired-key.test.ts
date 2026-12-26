import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@/generated/prisma/client";
import { exportJWK, generateKeyPair, jwtVerify, SignJWT, type CryptoKey, type JWK } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { parseEnvelope, sealSecret, secretAad, signWebhook, type ConsumerConfig } from "@/lib/admetos/bus";
import { receiveDelivery } from "@/lib/admetos/inbound";
import { CONSUMED_EVENT_TYPES } from "@/lib/admetos/intake";
import { ACCOUNTS_SIGNING_KEY_RETIRED, readRetiredKey } from "@/lib/admetos/members";
import { remoteJwks, resetKeyCaches, type RetiredKeyStore } from "@/lib/admetos/tokens";

/**
 * ADR 0028: when Accounts retires a signing key it leaves the JWKS at once.
 * Without the event Scalar stops accepting it within two minutes (the cached
 * set's age, not jose's ten); with com.admetos.accounts.signing_key.retired
 * delivered, at once. The current key keeps verifying. A fake issuer and a
 * fake clock; nothing leaves the process.
 */

const ISSUER = "https://accounts.admetos.test";
const JWKS_URI = `${ISSUER}/.well-known/jwks.json`;
const START = Date.parse("2026-12-08T12:00:00Z");
const ORG = "org_acme12345";
const SECRET = "whsec_placeholder_keys";
const CFG: ConsumerConfig = {
  eventsUrl: "https://events.admetos.test",
  issuer: ISSUER,
  clientId: "scalar-web",
  clientSecret: "placeholder-client-secret",
  secretKey: Buffer.alloc(32, 7),
};

type Key = { kid: string; priv: CryptoKey; jwk: JWK };
let current: Key;
let retired: Key;
let published: Key[];
/** The admetos_retired_keys table every instance of Scalar shares. */
let retiredRows: Set<string>;
const retiredStore = {
  admetosRetiredKey: {
    findUnique: async ({ where }: { where: { kid: string } }) => (retiredRows.has(where.kid) ? { kid: where.kid } : null),
    upsert: async ({ where }: { where: { kid: string } }) => {
      retiredRows.add(where.kid);
      return { kid: where.kid };
    },
  },
};

async function key(kid: string): Promise<Key> {
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  return { kid, priv: privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" } };
}

async function accepted(k: Key): Promise<boolean> {
  const token = await new SignJWT({ org: { id: ORG, role: "member" } })
    .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: k.kid })
    .setIssuer(ISSUER)
    .setAudience("urn:admetos:app:scalar")
    .setSubject("usr_ada00001")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(k.priv);
  return jwtVerify(token, remoteJwks(JWKS_URI, retiredStore as unknown as RetiredKeyStore), { issuer: ISSUER, audience: "urn:admetos:app:scalar" }).then(
    () => true,
    () => false,
  );
}

/** Only what receiveDelivery reads before a retired key is handled: the org's subscriptions. */
function db(orgWithSubscription = ORG): PrismaClient {
  const rows = [{ orgId: orgWithSubscription, filter: ACCOUNTS_SIGNING_KEY_RETIRED, subscriptionId: "sub_keys", sealedSecret: sealSecret(CFG.secretKey, SECRET, secretAad(orgWithSubscription, "sub_keys")) }];
  return {
    admetosSubscription: { findMany: async ({ where }: { where: { orgId: string } }) => rows.filter((r) => r.orgId === where.orgId) },
    ...retiredStore,
  } as unknown as PrismaClient;
}

function retiredEvent(data: Record<string, unknown>, over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    specversion: "1.0",
    id: randomUUID(),
    type: ACCOUNTS_SIGNING_KEY_RETIRED,
    source: "adm://accounts",
    orgid: ORG,
    subject: `urn:admetos:accounts:signing_key:${retired.kid}`,
    actortype: "system",
    actorid: "accounts",
    time: new Date(START).toISOString(),
    data,
    ...over,
  });
}

beforeAll(async () => {
  current = await key("key-current");
  retired = await key("key-retired");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  published = [current, retired];
  retiredRows = new Set();
  resetKeyCaches();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return url === JWKS_URI ? Response.json({ keys: published.map((k) => k.jwk) }) : new Response("not found", { status: 404 });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a signing key Accounts retired", () => {
  it("stops verifying once the cached key set is two minutes old, without the event", async () => {
    expect(await accepted(retired)).toBe(true);
    published = [current];
    vi.setSystemTime(START + 119_000);
    expect(await accepted(retired)).toBe(true);
    vi.setSystemTime(START + 121_000);
    expect(await accepted(retired)).toBe(false);
    expect(await accepted(current)).toBe(true);
  });

  it("stops verifying at once when signing_key.retired arrives with {kid} alone, signed for the org", async () => {
    expect(await accepted(retired)).toBe(true);
    const raw = retiredEvent({ kid: retired.kid });
    expect(await receiveDelivery(db(), CFG, raw, signWebhook(SECRET, raw))).toEqual({ status: 200, result: "applied" });
    expect(await accepted(retired)).toBe(false);
    expect(await accepted(current)).toBe(true);
  });

  it("is refused by every instance, not only the one the event reached", async () => {
    expect(await accepted(retired)).toBe(true);
    const raw = retiredEvent({ kid: retired.kid });
    expect(await receiveDelivery(db(), CFG, raw, signWebhook(SECRET, raw))).toEqual({ status: 200, result: "applied" });
    // Another instance: its own memory knows nothing of the event, and its
    // cached key set still holds the retired key.
    resetKeyCaches();
    expect(await accepted(current)).toBe(true);
    expect(await accepted(retired)).toBe(false);
    expect(await accepted(current)).toBe(true);
  });

  it("is not forgotten for an unsigned or forged delivery, or one for an org Scalar holds no subscription for", async () => {
    expect(await accepted(retired)).toBe(true);
    const raw = retiredEvent({ kid: retired.kid });
    expect(await receiveDelivery(db(), CFG, raw, null)).toEqual({ status: 401 });
    expect(await receiveDelivery(db(), CFG, raw, signWebhook("whsec_forged", raw))).toEqual({ status: 401 });
    expect(await receiveDelivery(db("org_initech99"), CFG, raw, signWebhook(SECRET, raw))).toEqual({ status: 401 });
    expect(await accepted(retired)).toBe(true);
  });

  it("is read from the kid alone, and not from a subject naming another key or another publisher", () => {
    expect(readRetiredKey(parseEnvelope(retiredEvent({ kid: retired.kid }))!)).toBe(retired.kid);
    expect(readRetiredKey(parseEnvelope(retiredEvent({ kid: retired.kid }, { subject: undefined }))!)).toBe(retired.kid);
    expect(readRetiredKey(parseEnvelope(retiredEvent({}))!)).toBeNull();
    expect(readRetiredKey(parseEnvelope(retiredEvent({ kid: retired.kid }, { subject: "urn:admetos:accounts:signing_key:other" }))!)).toBeNull();
    expect(readRetiredKey(parseEnvelope(retiredEvent({ kid: retired.kid }, { source: "adm://podium" }))!)).toBeNull();
  });

  it("is an event Scalar subscribes to", () => {
    expect(CONSUMED_EVENT_TYPES).toContain(ACCOUNTS_SIGNING_KEY_RETIRED);
  });
});
