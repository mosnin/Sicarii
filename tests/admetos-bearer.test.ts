import { describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, type JWTPayload } from "jose";

import {
  MAX_TOKEN_LIFETIME_SECONDS,
  looksLikeJwt,
  mayCall,
  principalFor,
  resolveAdmetosBearer,
  setBearerKeys,
  verifyAdmetosBearer,
  type VerifiedBearer,
} from "@/lib/admetos/bearer";
import { AdmetosError } from "@/lib/admetos/tokens";
import { childTraceparent, currentTraceparent, parseTraceparent, traceHeaders, withTraceparent } from "@/lib/admetos/trace";
import { contactEnvelopes } from "@/lib/admetos/outbox";
import { AUDIENCE, ISSUER, ORG, newKey, sign } from "./admetos-fakes";

const AGENT = { id: "agt_scout0001", name: "Scout" };

function personClaims(over: Partial<JWTPayload> = {}): JWTPayload {
  return {
    iss: ISSUER,
    aud: AUDIENCE,
    sub: "usr_alice0001",
    jti: "jti-person-0001",
    client_id: "mcp-client",
    app: "scalar",
    scope: "context:read context:write",
    org: { ...ORG, role: "member" },
    ...over,
  };
}

function agentClaims(over: Partial<JWTPayload> = {}): JWTPayload {
  return {
    iss: ISSUER,
    aud: AUDIENCE,
    sub: `agent:${AGENT.id}`,
    jti: "jti-agent-0001",
    client_id: "govern-web",
    app: "govern",
    scope: "context:read",
    org: { ...ORG, role: "agent" },
    agent: AGENT,
    ...over,
  };
}

async function setup() {
  const { key, jwk } = await newKey();
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const opts = { jwks, issuer: ISSUER, audience: AUDIENCE };
  const mint = (claims: JWTPayload, o: { typ?: string; iat?: number } = {}) =>
    sign(key, jwk.kid as string, claims, { typ: o.typ ?? "at+jwt", iat: o.iat });
  const mintFor = (claims: JWTPayload, iat: number, exp: number) =>
    new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid: jwk.kid as string, typ: "at+jwt" }).setIssuedAt(iat).setExpirationTime(exp).sign(key.privateKey);
  return { opts, mint, jwks, mintFor };
}

async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AdmetosError) return e.reason;
    throw e;
  }
  return "accepted";
}

describe("verifyAdmetosBearer", () => {
  it("accepts a person's access token for Scalar's audience", async () => {
    const { opts, mint } = await setup();
    const v = await verifyAdmetosBearer(await mint(personClaims()), opts);
    expect(v).toEqual({
      kind: "person",
      subject: "usr_alice0001",
      org: { ...ORG, role: "member" },
      scopes: ["context:read", "context:write"],
    });
  });

  it("accepts an agent token and names the agent", async () => {
    const { opts, mint } = await setup();
    const v = await verifyAdmetosBearer(await mint(agentClaims()), opts);
    expect(v).toEqual({ kind: "agent", agentId: AGENT.id, agentName: "Scout", orgId: ORG.id, scopes: ["context:read"] });
  });

  it("refuses the wrong type, audience, issuer or algorithm family", async () => {
    const { opts, mint } = await setup();
    expect(await reason(verifyAdmetosBearer(await mint(personClaims(), { typ: "JWT" }), opts))).toBe("invalid_token");
    expect(await reason(verifyAdmetosBearer(await mint(personClaims({ aud: "urn:admetos:app:tellme" })), opts))).toBe("invalid_token");
    expect(await reason(verifyAdmetosBearer(await mint(personClaims({ iss: "https://evil.test" })), opts))).toBe("invalid_token");
  });

  it("refuses the gateway's own audience even beside Scalar's", async () => {
    const { opts, mint } = await setup();
    const t = await mint(personClaims({ aud: [AUDIENCE, "urn:admetos:mcp"] }));
    expect(await reason(verifyAdmetosBearer(t, opts))).toBe("gateway_token");
  });

  it("refuses a token that lives longer than five minutes", async () => {
    const { opts, mintFor } = await setup();
    const iat = Math.floor(Date.now() / 1000);
    const long = await mintFor(personClaims(), iat, iat + MAX_TOKEN_LIFETIME_SECONDS + 60);
    expect(await reason(verifyAdmetosBearer(long, opts))).toBe("lifetime_out_of_bounds");
    const exact = await mintFor(personClaims(), iat, iat + MAX_TOKEN_LIFETIME_SECONDS);
    expect(await reason(verifyAdmetosBearer(exact, opts))).toBe("accepted");
  });

  it("refuses an expired token", async () => {
    const { opts, mint } = await setup();
    const iat = Math.floor(Date.now() / 1000) - 3600;
    expect(await reason(verifyAdmetosBearer(await mint(personClaims(), { iat }), opts))).toBe("invalid_token");
  });

  it("refuses machine tokens, delegated tokens and malformed agents", async () => {
    const { opts, mint } = await setup();
    expect(await reason(verifyAdmetosBearer(await mint(personClaims({ org: { ...ORG, role: "app" } })), opts))).toBe("not_a_person");
    expect(await reason(verifyAdmetosBearer(await mint(personClaims({ act: { sub: "agent:agt_x00000001" } })), opts))).toBe("delegated_token");
    expect(await reason(verifyAdmetosBearer(await mint(agentClaims({ sub: "agent:agt_other0001" })), opts))).toBe("agent_invalid");
    expect(await reason(verifyAdmetosBearer(await mint(agentClaims({ org: { ...ORG, role: "member" } })), opts))).toBe("agent_invalid");
    expect(await reason(verifyAdmetosBearer(await mint(agentClaims({ sid: "s1" })), opts))).toBe("agent_invalid");
    expect(await reason(verifyAdmetosBearer(await mint(personClaims({ org: undefined })), opts))).toBe("not_a_person");
  });
});

// A Prisma-shaped fake: just the five lookups the mapping reads.
function fakeDb(o: {
  workspace?: boolean;
  ended?: boolean;
  identity?: boolean;
  erased?: boolean;
  agentBlocked?: boolean;
  membership?: "admin" | "member" | null;
}) {
  return {
    admetosWorkspace: {
      findUnique: async () => (o.workspace === false ? null : { workspaceId: "ws_1", endedAt: o.ended ? new Date() : null }),
    },
    admetosIdentity: {
      findUnique: async () => (o.identity === false ? null : { userId: "user_alice", erasedAt: o.erased ? new Date() : null }),
    },
    admetosAgentBlock: { findUnique: async () => (o.agentBlocked ? { reason: "revoked" } : null) },
    admetosMembershipMark: { findUnique: async () => null },
    teamMember: { findUnique: async () => (o.membership === null ? null : { role: o.membership ?? "member" }) },
    user: { findUnique: async () => ({ firstName: "Alice", lastName: "Ng", email: "alice@acme.test" }) },
  } as unknown as Parameters<typeof principalFor>[0];
}

const person = (role: "owner" | "admin" | "member", scopes = ["context:read", "context:write"]): VerifiedBearer => ({
  kind: "person",
  subject: "usr_alice0001",
  org: { ...ORG, role },
  scopes,
});

describe("principalFor", () => {
  it("acts as the member, in the org's workspace, with their name", async () => {
    const out = await principalFor(fakeDb({ membership: "member" }), ISSUER, person("owner"));
    expect(out).toEqual({
      ok: true,
      principal: {
        accountId: "ws_1",
        role: "member",
        scopes: ["context:read", "context:write"],
        actorId: "user_alice",
        actorLabel: "Alice Ng",
        personId: "user_alice",
      },
    });
  });

  it("takes the lesser role: admin only when both Scalar and the token say so", async () => {
    const admin = await principalFor(fakeDb({ membership: "admin" }), ISSUER, person("owner"));
    const demoted = await principalFor(fakeDb({ membership: "admin" }), ISSUER, person("member"));
    expect(admin.ok && admin.principal.role).toBe("admin");
    expect(demoted.ok && demoted.principal.role).toBe("member");
  });

  it("never provisions: unknown org, unknown person and non-member are refused", async () => {
    expect(await principalFor(fakeDb({ workspace: false }), ISSUER, person("member"))).toEqual({ ok: false, status: 403, reason: "unknown_workspace" });
    expect(await principalFor(fakeDb({ identity: false }), ISSUER, person("member"))).toEqual({ ok: false, status: 403, reason: "unknown_person" });
    expect(await principalFor(fakeDb({ membership: null }), ISSUER, person("member"))).toEqual({ ok: false, status: 403, reason: "not_a_member" });
  });

  it("maps an agent to the workspace in its own name", async () => {
    const out = await principalFor(fakeDb({}), ISSUER, { kind: "agent", agentId: AGENT.id, agentName: "Scout", orgId: ORG.id, scopes: ["context:read"] });
    expect(out).toEqual({
      ok: true,
      principal: { accountId: "ws_1", role: "agent", scopes: ["context:read"], actorId: `admetos:${AGENT.id}`, actorLabel: "Scout" },
    });
    expect(await principalFor(fakeDb({ workspace: false }), ISSUER, { kind: "agent", agentId: AGENT.id, agentName: "Scout", orgId: "org_x", scopes: [] })).toMatchObject({ ok: false, status: 403 });
  });
});

describe("principalFor after a lifecycle event", () => {
  const agent: VerifiedBearer = { kind: "agent", agentId: AGENT.id, agentName: "Scout", orgId: ORG.id, scopes: ["context:read"] };

  it("refuses an erased person even while a membership is still mirrored", async () => {
    expect(await principalFor(fakeDb({ erased: true, membership: "admin" }), ISSUER, person("admin"))).toEqual({ ok: false, status: 403, reason: "unknown_person" });
  });

  it("refuses everyone once Scalar is uninstalled or the org deleted", async () => {
    expect(await principalFor(fakeDb({ ended: true, membership: "admin" }), ISSUER, person("admin"))).toEqual({ ok: false, status: 403, reason: "workspace_ended" });
    expect(await principalFor(fakeDb({ ended: true }), ISSUER, agent)).toEqual({ ok: false, status: 403, reason: "workspace_ended" });
  });

  it("refuses a revoked or stopped agent", async () => {
    expect(await principalFor(fakeDb({ agentBlocked: true }), ISSUER, agent)).toEqual({ ok: false, status: 403, reason: "agent_blocked" });
  });
});

describe("mayCall", () => {
  it("reads with either context scope, writes only with context:write", () => {
    expect(mayCall({ scopes: ["context:read"] }, "read")).toBe(true);
    expect(mayCall({ scopes: ["context:read"] }, "write")).toBe(false);
    expect(mayCall({ scopes: ["context:write"] }, "read")).toBe(true);
    expect(mayCall({ scopes: ["context:write"] }, "write")).toBe(true);
    expect(mayCall({ scopes: ["events:publish", "org:read"] }, "read")).toBe(false);
  });
});

describe("resolveAdmetosBearer", () => {
  it("passes over anything that is not this issuer's JWT", async () => {
    const cfg = { issuer: ISSUER, audience: AUDIENCE };
    expect(await resolveAdmetosBearer(fakeDb({}), cfg, "scl_abcdef")).toBeNull();
    expect(await resolveAdmetosBearer(fakeDb({}), null, "eyJa.eyJb.c")).toBeNull();
    const { mint } = await setup();
    expect(await resolveAdmetosBearer(fakeDb({}), cfg, await mint(personClaims({ iss: "https://other.test" })))).toBeNull();
    expect(looksLikeJwt("scl_abc")).toBe(false);
  });

  it("verifies and maps end to end, and answers 401 for a bad token", async () => {
    const { mint, jwks } = await setup();
    setBearerKeys(async () => jwks);
    try {
      const cfg = { issuer: ISSUER, audience: AUDIENCE };
      const ok = await resolveAdmetosBearer(fakeDb({ membership: "member" }), cfg, await mint(personClaims()));
      expect(ok).toMatchObject({ ok: true, principal: { accountId: "ws_1", role: "member" } });
      const bad = await resolveAdmetosBearer(fakeDb({}), cfg, await mint(personClaims({ aud: "urn:admetos:mcp" })));
      expect(bad).toEqual({ ok: false, status: 401, reason: "invalid_token" });
    } finally {
      setBearerKeys(null);
    }
  });
});

describe("trace context", () => {
  const parent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

  it("joins a valid parent's trace with a new span", () => {
    const child = childTraceparent(parent);
    expect(parseTraceparent(child)?.traceId).toBe("0af7651916cd43dd8448eb211c80319c");
    expect(child).not.toBe(parent);
  });

  it("starts a new trace for a missing or malformed parent", () => {
    for (const bad of [null, "garbage", "00-00000000000000000000000000000000-b7ad6b7169203331-01", "ff-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"]) {
      expect(parseTraceparent(childTraceparent(bad))).not.toBeNull();
      expect(parseTraceparent(childTraceparent(bad))?.traceId).not.toBe("0af7651916cd43dd8448eb211c80319c");
    }
  });

  it("carries the request's trace into outbound headers", () => {
    expect(currentTraceparent()).toBeNull();
    withTraceparent(parent, () => {
      // This work is a new span of the caller's trace, and each outbound call a span under it.
      expect(parseTraceparent(currentTraceparent())?.traceId).toBe("0af7651916cd43dd8448eb211c80319c");
      expect(currentTraceparent()!.split("-")[2]).not.toBe("b7ad6b7169203331");
      const out = traceHeaders().traceparent;
      expect(parseTraceparent(out)?.traceId).toBe("0af7651916cd43dd8448eb211c80319c");
      expect(out).not.toBe(currentTraceparent());
    });
  });
});

describe("contactEnvelopes (batched contact events)", () => {
  const at = new Date("2026-12-07T12:00:00Z");
  const contacts = [
    { id: "c1", userId: "ws_1", name: "Ada Park", email: "ada@acme.test", company: "Acme", entityId: "e1", updatedAt: at },
    { id: "c2", userId: "ws_1", name: "Bo Li", email: null, company: null, entityId: null, updatedAt: at },
    { id: "c3", userId: "personal_1", name: "Cy", email: null, company: null, entityId: null, updatedAt: at },
  ];
  const db = {
    contact: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => contacts.filter((c) => where.id.in.includes(c.id)) },
    admetosWorkspace: { findMany: async () => [{ workspaceId: "ws_1", orgId: ORG.id }] },
    entity: { findMany: async () => [{ id: "e1", name: "Acme" }] },
    admetosLink: { findMany: async () => [] },
  } as unknown as Parameters<typeof contactEnvelopes>[0];
  const cfg = { eventsUrl: "https://events.test", issuer: ISSUER, clientId: "c", clientSecret: "s" };

  it("one event per contact in a mapped workspace; created wins over updated", async () => {
    const out = await contactEnvelopes(db, cfg, [
      { id: "c1", name: "contact.updated" },
      { id: "c1", name: "contact.created" },
      { id: "c2", name: "contact.updated" },
      { id: "c3", name: "contact.created" },
      { id: "missing", name: "contact.created" },
    ]);
    expect(out.map((e) => [e.subject, e.type])).toEqual([
      ["urn:admetos:scalar:contact:c1", "com.admetos.scalar.contact.created"],
      ["urn:admetos:scalar:contact:c2", "com.admetos.scalar.contact.updated"],
    ]);
    expect(out[0]!.orgid).toBe(ORG.id);
    expect((out[0]!.data.links as { rel: string }[])[0]!.rel).toBe("part_of");
  });

  it("an empty batch reads nothing", async () => {
    expect(await contactEnvelopes(db, cfg, [])).toEqual([]);
  });
});
