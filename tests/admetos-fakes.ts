import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@/generated/prisma/client";
import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWK,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";

/**
 * Offline stand-ins for the Admetos issuer and for Postgres, used by
 * tests/admetos.test.ts and tests/admetos-conformance.test.ts. The issuer
 * signs with a local ES256 key and serves discovery, JWKS and a token endpoint
 * through a fake `fetch`; the database is an in-memory model of the Prisma
 * calls src/lib/admetos makes (sign-in, the webhook, the outbox) and the CRM
 * writes the conformance test drives over MCP, with transaction rollback and
 * P2002 on unique violations.
 */

// ----------------------------------------------------------------- issuer

export const ISSUER = "https://accounts.admetos.test";
export const CLIENT_ID = "scalar-web";
export const CLIENT_SECRET = "placeholder-client-secret";
export const AUDIENCE = "urn:admetos:app:scalar";

export type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;

export async function newKey(alg = "ES256"): Promise<{ key: KeyPair; jwk: JWK }> {
  const key = await generateKeyPair(alg, { extractable: true });
  const jwk = { ...(await exportJWK(key.publicKey)), kid: randomUUID(), alg, use: "sig" };
  return { key, jwk };
}

export async function sign(
  key: KeyPair,
  kid: string,
  payload: JWTPayload,
  opts: { typ?: string; alg?: string; iat?: number } = {},
): Promise<string> {
  const iat = opts.iat ?? Math.floor(Date.now() / 1000);
  return new SignJWT(payload)
    .setProtectedHeader({ alg: opts.alg ?? "ES256", kid, ...(opts.typ ? { typ: opts.typ } : {}) })
    .setIssuedAt(iat)
    .setExpirationTime(iat + 300)
    .sign(key.privateKey);
}

export const ORG = { id: "org_acme12345", slug: "acme", name: "Acme", role: "owner" as const };

export function idClaims(over: Partial<JWTPayload> = {}): JWTPayload {
  return {
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: "usr_alice0001",
    email: "Alice@Example.com",
    email_verified: true,
    name: "Alice Liddell",
    sid: "sid_1",
    ...over,
  };
}

export function accessClaims(over: Partial<JWTPayload> = {}): JWTPayload {
  return {
    iss: ISSUER,
    aud: [AUDIENCE, `${ISSUER}/oauth2/userinfo`],
    sub: "usr_alice0001",
    jti: "jti-access-0001",
    client_id: CLIENT_ID,
    scope: "openid profile email org:read",
    org: ORG,
    sid: "sid_1",
    ...over,
  };
}

export function logoutClaims(over: Partial<JWTPayload> = {}): JWTPayload {
  return {
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: "usr_alice0001",
    sid: "sid_1",
    jti: randomUUID(),
    events: { "http://schemas.openid.net/event/backchannel-logout": {} },
    ...over,
  };
}

export const DISCOVERY = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/oauth2/authorize`,
  token_endpoint: `${ISSUER}/oauth2/token`,
  jwks_uri: `${ISSUER}/.well-known/jwks.json`,
  end_session_endpoint: `${ISSUER}/oauth2/end-session`,
};

/**
 * A fake issuer behind a `fetch`. `issueCode` binds a code to the recorded
 * authorization request; the token endpoint answers only for that code, that
 * redirect URI, the app's resource, and the verifier whose S256 hash is the
 * recorded challenge.
 */
export class FakeIssuer {
  private codes = new Map<string, { challenge: string; redirectUri: string; nonce: string | null }>();
  /** Overrides applied to the next ID / access token minted (undefined deletes a claim). */
  idOverrides: Partial<JWTPayload> = {};
  accessOverrides: Partial<JWTPayload> = {};
  accessTyp: string | undefined = "at+jwt";
  omitAccessToken = false;
  discoveryIssuer = ISSUER;

  private constructor(readonly published: { key: KeyPair; jwk: JWK }) {}

  static async create(): Promise<FakeIssuer> {
    return new FakeIssuer(await newKey());
  }

  get kid(): string {
    return this.published.jwk.kid!;
  }

  jwks(): JWTVerifyGetKey {
    return createLocalJWKSet({ keys: [this.published.jwk] });
  }

  issueCode(authorize: URLSearchParams): string {
    const code = randomUUID();
    this.codes.set(code, {
      challenge: authorize.get("code_challenge") ?? "",
      redirectUri: authorize.get("redirect_uri") ?? "",
      nonce: authorize.get("nonce"),
    });
    return code;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith("/.well-known/openid-configuration")) {
      return Response.json({ ...DISCOVERY, issuer: this.discoveryIssuer });
    }
    if (url.pathname === "/oauth2/token") {
      return this.token(new URLSearchParams(String(init?.body ?? "")));
    }
    return new Response("not found", { status: 404 });
  };

  private async token(body: URLSearchParams): Promise<Response> {
    const bad = (error: string) => Response.json({ error }, { status: 400 });
    const bound = this.codes.get(body.get("code") ?? "");
    if (!bound) return bad("invalid_grant");
    this.codes.delete(body.get("code") ?? "");
    if (body.get("redirect_uri") !== bound.redirectUri) return bad("invalid_grant");
    if ((await s256(body.get("code_verifier") ?? "")) !== bound.challenge) return bad("invalid_grant");
    if (body.get("resource") !== AUDIENCE) return bad("invalid_target");

    const id_token = await sign(this.published.key, this.kid, {
      ...idClaims(bound.nonce ? { nonce: bound.nonce } : {}),
      ...this.idOverrides,
    });
    const access_token = await sign(
      this.published.key,
      this.kid,
      { ...accessClaims(), ...this.accessOverrides },
      { typ: this.accessTyp },
    );
    return Response.json({
      token_type: "Bearer",
      expires_in: 900,
      id_token,
      ...(this.omitAccessToken ? {} : { access_token }),
    });
  }
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return Buffer.from(digest).toString("base64url");
}

// ----------------------------------------------------------------- database

type Row = Record<string, unknown>;

interface Tables {
  users: Row[];
  identities: Row[];
  workspaces: Row[];
  members: Row[];
  sessions: Row[];
  logoutTokens: Row[];
  apiKeys: Row[];
  grants: Row[];
  oauthTokens: Row[];
  oauthCodes: Row[];
  contacts: Row[];
  entities: Row[];
  activities: Row[];
  subscriptions: Row[];
  inboundEvents: Row[];
  links: Row[];
  outbox: Row[];
  campaignResponses: Row[];
  agentBlocks: Row[];
  retiredKeys: Row[];
  membershipMarks: Row[];
  conversations: Row[];
  messages: Row[];
  memoryChunks: Row[];
  provenance: Row[];
  signals: Row[];
  panels: Row[];
  pipelineEntries: Row[];
}

function uniqueViolation(): Error {
  return Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
}

function isPlainObject(v: unknown): v is Row {
  return Boolean(v) && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v);
}

/** Flatten Prisma compound-unique keys (`issuer_subject: {...}`) into plain fields. */
function flat(where: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(where)) {
    if (k.includes("_") && isPlainObject(v)) Object.assign(out, v);
    else out[k] = v;
  }
  return out;
}

type Comparable = number | string | Date;

function fieldMatches(value: unknown, cond: unknown): boolean {
  if (isPlainObject(cond)) {
    if ("equals" in cond) {
      return cond.mode === "insensitive"
        ? String(value ?? "").toLowerCase() === String(cond.equals).toLowerCase()
        : value === cond.equals;
    }
    if ("in" in cond) return (cond.in as unknown[]).includes(value);
    if ("not" in cond && cond.not === null) return (value ?? null) !== null;
    // Comparisons never match a null, as in SQL.
    if (value === null || value === undefined) return false;
    const v = value as Comparable;
    if ("lt" in cond) return v < (cond.lt as Comparable);
    if ("lte" in cond) return v <= (cond.lte as Comparable);
    if ("gte" in cond) return v >= (cond.gte as Comparable);
    throw new Error(`fake db: unsupported condition ${JSON.stringify(cond)}`);
  }
  // A column never written reads as null, as in SQL.
  return (value ?? null) === cond;
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(flat(where)).every(([k, cond]) => {
    if (k === "NOT") return !matches(row, cond as Row);
    return fieldMatches(row[k], cond);
  });
}

function pick(row: Row, select?: Row): Row {
  if (!select) return { ...row };
  const out: Row = {};
  for (const k of Object.keys(select)) out[k] = row[k];
  return out;
}

export class FakeDb {
  t: Tables = {
    users: [],
    identities: [],
    workspaces: [],
    members: [],
    sessions: [],
    logoutTokens: [],
    apiKeys: [],
    grants: [],
    oauthTokens: [],
    oauthCodes: [],
    contacts: [],
    entities: [],
    activities: [],
    subscriptions: [],
    inboundEvents: [],
    links: [],
    outbox: [],
    campaignResponses: [],
    agentBlocks: [],
    retiredKeys: [],
    membershipMarks: [],
    conversations: [],
    messages: [],
    memoryChunks: [],
    provenance: [],
    signals: [],
    panels: [],
    pipelineEntries: [],
  };

  addUser(row: Partial<Row> & { email: string }): Row {
    const user = {
      id: randomUUID(),
      clerkId: `user_${randomUUID().slice(0, 8)}`,
      accountType: "user",
      workspaceName: null,
      firstName: "Existing",
      ...row,
    };
    this.t.users.push(user);
    return user;
  }

  private table(name: keyof Tables, unique: string[][], defaults: Row | (() => Row) = {}) {
    const rows = () => this.t[name];
    const find = (where: Row) => rows().find((r) => matches(r, where)) ?? null;
    const assertUnique = (candidate: Row, self?: Row) => {
      for (const cols of unique) {
        if (cols.some((c) => candidate[c] === null || candidate[c] === undefined)) continue;
        if (rows().some((r) => r !== self && cols.every((c) => r[c] === candidate[c]))) {
          throw uniqueViolation();
        }
      }
    };
    const create = (data: Row): Row => {
      const base = typeof defaults === "function" ? defaults() : defaults;
      const row: Row = { id: randomUUID(), createdAt: new Date(), ...base, ...data };
      assertUnique(row);
      rows().push(row);
      return row;
    };
    return {
      findUnique: async ({ where, select }: { where: Row; select?: Row }) => {
        const r = find(where);
        return r ? pick(r, select) : null;
      },
      findFirst: async ({ where, select }: { where: Row; select?: Row }) => {
        const r = find(where);
        return r ? pick(r, select) : null;
      },
      findMany: async ({ where = {}, select, take, orderBy }: { where?: Row; select?: Row; take?: number; orderBy?: Row }) => {
        let hit = rows().filter((r) => matches(r, where));
        const [key, dir] = Object.entries(orderBy ?? {})[0] ?? [];
        if (key) {
          const sign = dir === "desc" ? -1 : 1;
          // Dates and numbers compare by value, strings in code point order; the fake orders only by those.
          const at = (r: Row) => r[key] as number | string | Date;
          hit = [...hit].sort((a, b) => (at(a) < at(b) ? -sign : at(a) > at(b) ? sign : 0));
        }
        return hit.slice(0, take ?? Infinity).map((r) => pick(r, select));
      },
      count: async ({ where = {} }: { where?: Row } = {}) => rows().filter((r) => matches(r, where)).length,
      create: async ({ data, select }: { data: Row; select?: Row }) => pick(create(data), select),
      createMany: async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const d of data) {
          try {
            create(d);
            count++;
          } catch (e) {
            if (!skipDuplicates || (e as { code?: string }).code !== "P2002") throw e;
          }
        }
        return { count };
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = find(where);
        if (!row) throw Object.assign(new Error("not found"), { code: "P2025" });
        assertUnique({ ...row, ...data }, row);
        Object.assign(row, data);
        return { ...row };
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const hit = rows().filter((r) => matches(r, where));
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      },
      upsert: async ({ where, update, create: data }: { where: Row; update: Row; create: Row }) => {
        const row = find(where);
        if (row) {
          Object.assign(row, update);
          return { ...row };
        }
        return create(data);
      },
      delete: async ({ where }: { where: Row }) => {
        const row = find(where);
        if (!row) throw Object.assign(new Error("not found"), { code: "P2025" });
        this.t[name] = rows().filter((r) => r !== row);
        return { ...row };
      },
      deleteMany: async ({ where }: { where: Row }) => {
        const keep = rows().filter((r) => !matches(r, where));
        const count = rows().length - keep.length;
        this.t[name] = keep;
        return { count };
      },
    };
  }

  client(): PrismaClient {
    const api = {
      user: this.table("users", [["id"], ["clerkId"]], { accountType: "user", workspaceName: null,walletState:"local",reservedCredits:0 }),
      admetosIdentity: this.table("identities", [["issuer", "subject"], ["userId", "issuer"]]),
      admetosWorkspace: this.table("workspaces", [["issuer", "orgId"], ["workspaceId"]]),
      teamMember: this.table("members", [["workspaceId", "userId"]]),
      admetosSession: this.table("sessions", [["id"]], { revokedAt: null }),
      admetosLogoutToken: this.table("logoutTokens", [["issuer", "jti"]]),
      apiKey: this.table("apiKeys", [["id"]], { revokedAt: null }),
      oauthGrant: this.table("grants", [["id"]], { revokedAt: null }),
      oauthToken: this.table("oauthTokens", [["id"]], { revokedAt: null }),
      oauthAuthCode: this.table("oauthCodes", [["id"]], { consumedAt: null }),
      contact: this.table("contacts", [["id"]], () => ({ updatedAt: new Date(), entityId: null, tags: [] })),
      entity: this.table("entities", [["id"]]),
      activity: this.table("activities", [["id"]], { contactId: null, entityId: null, actorId: null, actorLabel: null }),
      admetosSubscription: this.table("subscriptions", [["subscriptionId"]]),
      admetosInboundEvent: this.table("inboundEvents", [["orgId", "eventId"]], { subject: null, subjectSeq: null, outcome: null }),
      campaignResponse: this.table("campaignResponses", [["userId", "responseUrn"]]),
      admetosLink: this.table("links", [["userId", "recordType", "rel", "urn"]]),
      admetosAgentBlock: this.table("agentBlocks", [["workspaceId", "agentId"]]),
      admetosRetiredKey: this.table("retiredKeys", [["kid"]]),
      admetosMembershipMark: this.table("membershipMarks", [["issuer", "orgId", "subject"]]),
      conversation: this.table("conversations", [["id"]]),
      message: this.table("messages", [["id"]]),
      memoryChunk: this.table("memoryChunks", [["id"]]),
      signal: this.table("signals", [["id"], ["userId", "dedupeKey"]]),
      // Read by the BI panels; no conformance rule writes a deal, so it stays empty.
      pipelineEntry: this.table("pipelineEntries", [["id"]]),
      panel: this.table("panels", [["id"]], () => ({ updatedAt: new Date(), authorId: null, authorLabel: null })),
      fieldProvenance: this.table("provenance", [["recordType", "recordId", "field"]], { agentId: null }),
      admetosOutbox: this.table("outbox", [["id"]], () => ({
        attempts: 0,
        nextAttemptAt: new Date(),
        publishedAt: null,
        droppedAt: null,
        lastError: null,
      })),
      // This in-memory conformance fixture has no leases. Real lock contention
      // and receipt insertion are exercised against Postgres in sales-fleet.
      salesResearchRequest: { groupBy: async () => [] },
      agentCallLog: { create: async () => ({}) },
      salesGraphSpace: { findUnique: async () => null },
      salesResearchPlan: { findMany: async () => [], findFirst: async () => null },
      salesResearchStep: { findFirst: async () => null },
      salesResearchPolicy: { findUnique: async () => null },
      pipeline: { findFirst: async () => null, findMany: async () => [], findUnique: async () => null },
      $queryRaw: async (sql: TemplateStringsArray | { strings:string[] }, id: string, accountId?: string) => {
        if ("strings" in sql) return []; // Aggregate reports over the empty workspace.
        // Key authorization includes the database clock in its projection.
        if (sql[0].includes("FROM api_keys"))
          return this.t.apiKeys.filter((k) => k.id === id && k.userId === accountId).map((k) => ({
            accessProfile: "workspace", expiresAt: null, projectId: null, ...k, now: new Date(),
          }));
        const text = sql.join("?");
        if (text.includes("FROM agent_call_logs")) return [{total:0,succeeded:0,failed:0,denied:0,measured:0,mcp:0,internal:0,latency:null}];
        if (text.includes("WITH projects AS")) return [{projects:0,paused:0,slots:0,active:0,held:0,expired:0,waiting:0,ready:0,overdue:0,done:0}];
        if (text.includes("FROM scalar_research_requests")) return [{research:0,scheduled:0,proposed:0,stopped:0,delayed:0,unresolved:0,approvals:0,historyPending:0,historyOverdue:0,failedMail:0,maybeSent:0,heldMail:0,mailErrors:0,readingFailed:0,pausedInboxes:0,activeInboxes:0,domains:0,dns:0,registrationReview:0,inboxRecovery:0,renewals:0,agentAccess:true,sendingPaused:false}];
        if (text.includes("WITH queue_windows"))return [];
        if (text.includes("FROM admetos_outbox")) return [{pending:0,dropped:0,overdue:0}];
        if (sql[0].includes("clock_timestamp()")) return [{ at: new Date() }];
        if (sql[0].includes("FROM outreach_settings")) return [];
        if (sql[0].includes("FROM oauth_grants")) return this.t.grants.filter(g=>g.id===id&&!g.revokedAt);
        if (sql[0].includes("FROM admetos_workspaces"))
          return this.t.workspaces.filter(w => w.workspaceId === id);
        throw new Error("Unexpected query in conformance fixture");
      },
      $executeRaw: async (sql: TemplateStringsArray | { strings: string[] }) => {
        const first = ("strings" in sql ? sql.strings : sql)[0];
        if (first.includes("FROM admetos_workspaces") || first.includes("UPDATE scalar_sales_graph_spaces") || first.includes("WITH revoked AS") || first.includes("WITH disabled AS") || first.includes("WITH stopped AS") || first.includes("UPDATE users")) return 0;
        throw new Error("Unexpected SQL in conformance fixture");
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const snapshot = structuredClone(this.t);
        try {
          return await fn(api);
        } catch (e) {
          this.t = snapshot;
          throw e;
        }
      },
    };
    return api as unknown as PrismaClient;
  }
}
