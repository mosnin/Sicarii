/**
 * The Admetos conformance kit (Admetos platform/packages/conformance, vendored
 * in tests/support/admetos-conformance) run against Scalar's real handlers: the
 * manifest Scalar serves, POST /api/webhooks/admetos with each delivery signed
 * by the secret of the subscription Scalar made and sealed for it, the TellMe
 * intake and the outbox drain that publishes its reaction (named by causation), the Accounts lifecycle events on people seeded the way sign-in
 * and the MCP tools leave them, Admetos tokens on the MCP endpoint, back-channel
 * logout, the envelopes Scalar publishes, and tools/list against mcp.tools.
 *
 * The issuer is the kit's mock issuer, served on loopback so Scalar discovers
 * it and fetches its keys as it does in production. Postgres is the in-memory
 * fake in tests/admetos-fakes.ts, put behind @/lib/prisma so the route
 * handlers run unchanged.
 *
 * Every rule of the kit applies to Scalar, the AI client profiles (ADR 0058)
 * included, against Scalar's own endpoint in process. Supplying notApplicable
 * turns on the kit's full accounting, so a rule Scalar's adapters stopped
 * reaching would fail rather than drop out of the results. One client profile
 * is a known gap, asserted to fail only for its reason (KNOWN_CLIENT_GAPS).
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { OPTIONS as mcpOptions, POST as mcpPost } from "@/app/api/mcp/[transport]/route";
import { POST as logoutPost } from "@/app/api/auth/admetos/backchannel-logout/route";
import { POST as webhookPost } from "@/app/api/webhooks/admetos/route";
import * as authorizationServerMetadata from "@/app/oauth/metadata/authorization-server/route";
import * as protectedResourceMetadata from "@/app/oauth/metadata/protected-resource/route";
import { resolveAdmetosBearer } from "@/lib/admetos/bearer";
import { busConfig, consumerConfig, TokenCache, type BusDeps } from "@/lib/admetos/bus";
import { admetosConfig, siteOrigin } from "@/lib/admetos/config";
import { GET as discovery } from "@/app/api/auth/admetos/manifest/route";
import { SALES_PREVIEW } from "@/lib/deployment";
import { SCALAR_MCP_TOOLS } from "@/lib/admetos/mcp-tools";
import { buildEnvelope, dealEventData } from "@/lib/admetos/objects";
import { publishEnrichmentCorrection, withActingAgent } from "@/lib/admetos/corrections";
import { contactEnvelope, drainOutbox } from "@/lib/admetos/outbox";
import { normalizePanel, PRESETS } from "@/lib/panels/vocabulary";
import { recordProvenance } from "@/lib/provenance";
import { traceIdOf } from "@/lib/admetos/trace";
import { prismaAdmetosStore } from "@/lib/admetos/store";
import { ensureSubscriptions } from "@/lib/admetos/subscriptions";
import { discover, remoteJwks, resetKeyCaches, verifyAccessToken } from "@/lib/admetos/tokens";

import { FakeDb } from "./admetos-fakes";
import * as kit from "./support/admetos-conformance/index.js";
import {
  byCausation,
  formatResults,
  mockIssuer,
  recordingBus,
  CLIENT_PROFILE_RULES,
  CLIENT_TOOL_RULES,
  RULE_IDS,
  runConformance,
  TEST_ORG,
  type CheckResult,
  type MemberRole,
  type MockIssuer,
  type SeededMember,
} from "./support/admetos-conformance/index.js";

// The route handlers import the shared client; hand them the fake.
const live = vi.hoisted(() => ({ db: {} as object }));
vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_t, key) => Reflect.get(live.db, key) }) }));

const SITE = "https://www.tryscalar.xyz";
const mcpUrl = () => `${siteOrigin()}/api/mcp/mcp`;
const EVENTS_URL = "https://events.conformance.invalid";
const AUDIENCE = "urn:admetos:app:scalar";

let issuerHttp: Server | undefined;
let iss: MockIssuer;

/** The kit's mock issuer on loopback: discovery and its key set, which is all Scalar fetches from an issuer. */
async function serveIssuer(): Promise<MockIssuer> {
  let url = "";
  issuerHttp = createServer((req, res) => {
    const pathname = new URL(req.url!, url).pathname;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (pathname === "/.well-known/openid-configuration") {
      return send(200, {
        issuer: url,
        authorization_endpoint: `${url}/oauth2/authorize`,
        token_endpoint: `${url}/oauth2/token`,
        jwks_uri: `${url}/.well-known/jwks.json`,
        end_session_endpoint: `${url}/oauth2/end-session`,
      });
    }
    if (pathname === "/.well-known/jwks.json") return send(200, issuer.publicJwks);
    send(404, {});
  });
  await new Promise<void>((r) => issuerHttp!.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(issuerHttp.address() as AddressInfo).port}`;
  // Asked for only after this resolves: Scalar fetches the key set when it first checks a token.
  const issuer = await mockIssuer(url);
  return issuer;
}

beforeAll(async () => {
  iss = await serveIssuer();
  // Accounts addresses logout tokens to the app's OAuth client id; the kit uses the manifest id in its place.
  vi.stubEnv("ADMETOS_ISSUER", iss.issuer);
  vi.stubEnv("ADMETOS_CLIENT_ID", "scalar");
  vi.stubEnv("ADMETOS_CLIENT_SECRET", "placeholder-conformance-secret");
  vi.stubEnv("ADMETOS_EVENTS_URL", EVENTS_URL);
  vi.stubEnv("ADMETOS_WEBHOOK_SECRET_KEY", Buffer.alloc(32, 9).toString("base64"));
  vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (issuerHttp) await new Promise((r) => issuerHttp!.close(r));
});

/**
 * The kit's fake bus and Accounts, for Scalar's own calls outside a run: the
 * token endpoint and the subscriptions API, which hands out a signing secret
 * per subscription and answers which one a delivery goes out under
 * (`secretFor`).
 */
const platformBus = () => recordingBus({ app: "scalar", issuer: iss.issuer, eventsUrl: EVENTS_URL });

/**
 * Scalar's MCP endpoint in process, as a person's AI client reaches it at
 * tryscalar.xyz/api/mcp/mcp: the route, and the discovery documents
 * next.config.ts rewrites /.well-known/oauth-protected-resource,
 * /.well-known/oauth-authorization-server and /.well-known/openid-configuration
 * to. Anything else answers 404, as Next does for a path with no route.
 */
function mcpEndpoint(token: () => Promise<string>): kit.McpEndpoint {
  return {
    url: mcpUrl(),
    authorizationServer: true,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const at = (prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);
      if (pathname === "/api/mcp/mcp") return req.method === "OPTIONS" ? mcpOptions() : mcpPost(req);
      const doc = at("/.well-known/oauth-protected-resource")
        ? protectedResourceMetadata
        : at("/.well-known/oauth-authorization-server") || at("/.well-known/openid-configuration")
          ? authorizationServerMetadata
          : null;
      if (!doc) return new Response(null, { status: 404 });
      return req.method === "OPTIONS" ? doc.OPTIONS() : doc.GET(req);
    },
    async token(profile) {
      const t = await token();
      return profile.pastedHeader === "authorization" ? `Bearer ${t}` : t;
    },
  };
}

/** An MCP session on Scalar's endpoint, through the route handler, with this bearer. */
async function mcp<T>(token: string, session: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: "conformance", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl()), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (input, init) => mcpPost(new Request(input, init)),
  });
  await client.connect(transport);
  try {
    return await session(client);
  } finally {
    await client.close();
  }
}

async function callTool(client: Client, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  if (res.isError) throw new Error(`${name}: ${res.content[0]?.text}`);
  return JSON.parse(res.content[0]!.text) as Record<string, unknown>;
}

const accountsUrn = (userId: string) => `urn:admetos:accounts:person:${userId}`;

/** Models the in-memory fake does not hold (the outbound loop's tables) answer as empty, as for a new workspace. */
function withEmptyTables(base: Record<string, unknown>): object {
  const empty = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    count: async () => 0,
    aggregate: async () => ({ _sum: {}, _count: 0, _avg: {}, _max: {}, _min: {} }),
    groupBy: async () => [],
    upsert: async (args: { create?: object }) => ({ ...(args?.create ?? {}) }),
    create: async (args: { data?: object }) => ({ ...(args?.data ?? {}) }),
  };
  return new Proxy(base, { get: (t, key) => (key in t ? t[key as string] : typeof key !== "string" || key.startsWith("$") ? undefined : empty) });
}

/**
 * Runs the suite against Scalar. With `personRowOldest`, the first reaction's drain finds a person's MCP contact
 * as its oldest due row, so it mints its token on a trace no delivery started.
 */
async function conformance(opts: { personRowOldest?: boolean } = {}) {
  // Each run starts from the issuer's key set as published: an earlier run retired one of its keys.
  resetKeyCaches();
  const db = new FakeDb();
  const client = db.client();
  live.db = withEmptyTables(client as unknown as Record<string, unknown>);
  const cfg = consumerConfig()!;
  const store = prismaAdmetosStore(client);

  /** Sign a person in as Admetos would, which is how Scalar comes to hold anyone in an org's workspace. */
  async function signIn(subject: string, name: string, email: string, role: MemberRole, orgId = TEST_ORG.id) {
    return store.signIn({
      issuer: iss.issuer,
      subject,
      email: email.toLowerCase(),
      emailVerified: true,
      name,
      sid: `sid_${randomUUID()}`,
      org: { ...TEST_ORG, id: orgId, slug: orgId, role },
      expiresAt: new Date(Date.now() + 3600_000),
    });
  }
  // The kit's person tokens are for usr_test0001, an admin of TEST_ORG.
  const owner = await signIn("usr_test0001", "Test Owner", "owner@conformance.invalid", TEST_ORG.role as MemberRole);
  const workspaceId = owner.workspaceId;
  // Scalar subscribes the way its daily job does; the kit signs each delivery with the secret of the
  // subscription it goes out under, one Scalar was handed and sealed.
  const subscribing = platformBus();
  const ensured = await ensureSubscriptions(client, cfg, TEST_ORG.id, {
    deps: { fetch: subscribing.fetch, now: Date.now, cache: new TokenCache() },
  });
  expect(ensured.ok).toBe(true);
  const subscribed = new Set<string>([TEST_ORG.id]);
  expect(subscribing.subscriptions.length).toBeGreaterThan(0);

  const orgWorkspace = (orgId: string) => db.t.workspaces.find((w) => w.issuer === iss.issuer && w.orgId === orgId)?.workspaceId as string | undefined;
  const userOf = (subject: string) => db.t.identities.find((i) => i.issuer === iss.issuer && i.subject === subject)?.userId as string | undefined;
  async function roleOf(orgId: string, subject: string): Promise<MemberRole | null> {
    const ws = orgWorkspace(orgId);
    const userId = userOf(subject);
    const m = db.t.members.find((r) => r.workspaceId === ws && r.userId === userId);
    return (m?.role as MemberRole | undefined) ?? null;
  }

  const issuerKeys = async () => remoteJwks((await discover(iss.issuer)).jwks_uri, client);
  const accepted = (p: Promise<unknown>) => p.then(() => true, () => false);

  let responses = 0;
  /** A TellMe response the respondent shared: Scalar makes a contact of it. A new response, and event, each time. */
  const tellmeResponse = () => {
    const n = ++responses;
    return {
      specversion: "1.0",
      id: `evt_tellme_${randomUUID()}`,
      source: "adm://tellme",
      type: "com.admetos.tellme.response.submitted",
      time: new Date().toISOString(),
      subject: `urn:admetos:tellme:response:resp_conformance_${n}`,
      datacontenttype: "application/json",
      data: {
        object: { is: "document", title: "Response to Customer intake" },
        respondent: { email: `respondent${n}@conformance.invalid`, name: `Respondent ${n}`, company: "Conformance Co" },
      },
      orgid: TEST_ORG.id,
      actortype: "system",
      actorid: "tellme",
    };
  };
  const roleChanged = (userId: string, role: MemberRole, previousRole: MemberRole) => ({
    specversion: "1.0",
    id: `evt_accounts_${randomUUID()}`,
    source: "adm://accounts",
    type: "com.admetos.accounts.member.role_changed",
    time: new Date().toISOString(),
    subject: accountsUrn(userId),
    datacontenttype: "application/json",
    data: { org: TEST_ORG.id, memberId: `mem_${userId}`, userId, role, previousRole, by: "usr_conformance_admin" },
    orgid: TEST_ORG.id,
    actortype: "system",
    actorid: "accounts",
  });

  const webhook = async (body: string, headers: Record<string, string>) =>
    webhookPost(new NextRequest(`${siteOrigin()}/api/webhooks/admetos`, { method: "POST", headers, body }));

  // The outbox drain is the Inngest cron's: each run is ten minutes after the last, past any retry delay.
  let clock = Date.now();
  const tokens = new TokenCache();
  /** The trace of each machine token the reaction's drains mint. */
  const tokenTraces: string[] = [];
  /** The person's contact queued as the oldest due row, when `personRowOldest`. */
  let personRow: { id: string; trace: string } | undefined;
  /** A person makes a contact over MCP, and its outbox row is backdated to before every other. */
  const queuePersonContactFirst = async () => {
    const queued = new Set(db.t.outbox.map((r) => r.id));
    const token = await iss.accessToken({ audience: AUDIENCE, sub: "usr_test0001", scope: "context:write" });
    await mcp(token, (c) => callTool(c, "create_contact", { name: "Olive Oldest", email: "olive.oldest@conformance.invalid", company: "Oldest Co" }));
    const row = db.t.outbox.find((r) => !queued.has(r.id));
    if (!row) throw new Error("create_contact queued no outbox row");
    row.createdAt = new Date(0);
    return { id: row.id as string, trace: traceIdOf((row.envelope as { traceparent?: string }).traceparent) };
  };
  /** Publish whatever earlier rules left queued, so publish's drain sends only what Scalar does on its own. */
  const flushOutbox = () =>
    drainOutbox(client, { cfg: busConfig(), deps: { fetch: platformBus().fetch, now: () => clock, cache: new TokenCache() }, limit: 500 });

  const { ok, results } = await runConformance(
    {
      manifest: await discovery().json(),
      webhookSecret: subscribing.secretFor,
      receiveWebhook: async (body, headers) => (await webhook(body, headers)).status,
      // Everything Scalar holds, as JSON. The (org, event id) ledger is delivery bookkeeping.
      snapshot: async () => JSON.parse(JSON.stringify(db.t)),
      bookkeeping: ["inboundEvents"],
      inboundEvent: async () => tellmeResponse(),
      // Between the delivery and its redelivery, the owner deletes the contact the response made, through the
      // MCP tool. A redelivery applied again would make it anew; Scalar's (org, event id) ledger and the
      // response's from link each keep it deleted.
      undoInbound: async (e) => {
        const email = (e.data as { respondent: { email: string } }).respondent.email;
        const contact = db.t.contacts.find((c) => c.userId === workspaceId && c.email === email);
        if (!contact) throw new Error(`undoInbound: no contact for ${email}`);
        const token = await iss.accessToken({ audience: AUDIENCE, sub: "usr_test0001", scope: "context:write" });
        await mcp(token, (c) => callTool(c, "delete_contact", { id: contact.id }));
      },
      // A delivery runs the webhook route; the reaction leaves through the outbox, which the drain publishes.
      react: async (body, headers, platform) => {
        if (opts.personRowOldest && personRow === undefined) personRow = await queuePersonContactFirst();
        const res = await webhook(body, headers);
        if (res.status !== 200) throw new Error(`delivery got ${res.status}`);
        clock += 10 * 60_000;
        const fetchLogged: typeof fetch = (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.pathname.endsWith("/token")) tokenTraces.push(traceIdOf(new Headers(init?.headers).get("traceparent")));
          return platform.fetch(input, init);
        };
        const deps: BusDeps = { fetch: fetchLogged, now: () => clock, cache: tokens };
        return drainOutbox(client, { cfg: { ...busConfig()!, eventsUrl: platform.eventsUrl }, deps, now: new Date(clock) });
      },
      // The reaction is the rows that name the delivery as their cause. The drain also sends what earlier
      // rules queued, each row on its own trace: an earlier delivery's, which the kit leaves out by itself,
      // or a person's, such as a contact made over MCP, which only this attribution leaves out. Its token is
      // minted on the oldest due row's trace, whoever queued it; the second conformance test makes it a person's.
      attribute: byCausation,
      // What Scalar calls on its own: a new org's subscriptions (the daily job), and a person's new contact
      // leaving through the outbox drain (the minute cron). Neither was started by a delivery.
      publish: async (platform) => {
        await flushOutbox();
        const otherOrg = "org_conformance_publisher";
        await signIn("usr_conformance_publisher", "Pat Publisher", "pat.publisher@conformance.invalid", "admin", otherOrg);
        const deps: BusDeps = { fetch: platform.fetch, now: () => clock, cache: new TokenCache() };
        const cfgAt = { ...busConfig()!, eventsUrl: platform.eventsUrl };
        await ensureSubscriptions(client, { ...cfg, ...cfgAt }, otherOrg, { deps });
        const token = await iss.accessToken({ audience: AUDIENCE, sub: "usr_test0001", scope: "context:write" });
        await mcp(token, (c) => callTool(c, "create_contact", { name: "Lin Lead", email: "lin.lead@conformance.invalid", company: "Lead Co" }));
        return drainOutbox(client, { cfg: cfgAt, deps, now: new Date(clock) });
      },
      // Accounts' role changes about one person. A newer one wins whatever order they arrive in.
      ordering: {
        async events(key) {
          const userId = `usr_${key.replace(/-/g, "_")}`;
          await signIn(userId, `Ordered ${key}`, `${key}@conformance.invalid`, "admin");
          return [roleChanged(userId, "member", "admin"), roleChanged(userId, "admin", "member"), roleChanged(userId, "member", "admin")];
        },
        async state(subject) {
          return { role: await roleOf(TEST_ORG.id, subject.slice(accountsUrn("").length)) };
        },
      },
      members: {
        // Signed in with Admetos, then worked through the MCP gateway: added a contact and logged a note on it.
        async seed(m: SeededMember) {
          await signIn(m.userId, m.name, m.email, m.role, m.org);
          // A workspace new to Scalar subscribes the way the daily job does, so its deliveries verify.
          if (m.org !== TEST_ORG.id && !subscribed.has(m.org)) {
            subscribed.add(m.org);
            const out = await ensureSubscriptions(client, cfg, m.org, { deps: { fetch: subscribing.fetch, now: Date.now, cache: new TokenCache() } });
            if (!out.ok) throw new Error(`could not subscribe ${m.org}`);
          }
          const token = await iss.accessToken({ audience: AUDIENCE, sub: m.userId, org: { ...TEST_ORG, id: m.org, role: m.role }, scope: "context:write" });
          await mcp(token, async (c) => {
            const contact = await callTool(c, "create_contact", { name: "Grace Prospect", email: `prospect.${randomUUID()}@conformance.invalid`, company: "Prospect Co" });
            await callTool(c, "add_activity", { contactId: contact.id, kind: "note", body: "Called about the renewal." });
          });
        },
        role: (orgId, subject) => roleOf(orgId, subject),
        async workRecords(orgId) {
          const ws = orgWorkspace(orgId);
          return db.t.contacts.filter((c) => c.userId === ws).length + db.t.activities.filter((a) => a.userId === ws).length;
        },
      },
      // Whether the person's Admetos sign-in to that org's workspace would still be let in: an
      // unrevoked, unexpired session row, which is what every server-side read of the user requires.
      sessionLive: async (orgId: string, subject: string) => {
        const ws = orgWorkspace(orgId);
        const userId = userOf(subject);
        if (!ws || !userId) return false;
        return db.t.sessions.some(
          (r) => r.workspaceId === ws && r.userId === userId && r.revokedAt === null && new Date(r.expiresAt as Date).getTime() > Date.now(),
        );
      },
      // An Admetos token on the MCP endpoint: tools/list through the route's auth.
      acceptsToken: (token) => accepted(mcp(token, (c) => c.listTools())),
      // Every call an Admetos token makes on the endpoint reads or writes the workspace.
      requiredScopes: ["context:read", "context:write"],
      // Sign-in's access-token check (completeSignIn): only a person's org role passes.
      acceptsPersonToken: async (token) =>
        accepted(verifyAccessToken(token, { jwks: await issuerKeys(), issuer: iss.issuer, audience: AUDIENCE })),
      // The MCP endpoint serves people and agents: who its bearer resolution authenticated the caller as.
      acceptsAgentToken: async (token) => {
        const out = await resolveAdmetosBearer(client, admetosConfig(), token);
        if (out?.ok !== true) return null;
        return out.principal.role === "agent" ? "agent" : "person";
      },
      requiredAgentScopes: ["context:read", "context:write"],
      receiveLogout: async (token) =>
        (
          await logoutPost(
            new Request(`${siteOrigin()}/api/auth/admetos/backchannel-logout`, {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({ logout_token: token }).toString(),
            }),
          )
        ).status,
      // What Scalar publishes, from the builders the outbox uses.
      objectEvents: async () => {
        const at = new Date();
        const contact = { id: randomUUID(), userId: workspaceId, name: "Ada Prospect", email: "ada.prospect@conformance.invalid", company: "Prospect Co", entityId: null, updatedAt: at };
        db.t.contacts.push(contact);
        const created = await contactEnvelope(client, busConfig()!, contact.id, "contact.created");
        const updated = await contactEnvelope(client, busConfig()!, contact.id, "contact.updated");
        const deal = (stage: "WON" | "LOST") =>
          buildEnvelope({
            name: stage === "WON" ? "deal.won" : "deal.lost",
            kind: "deal",
            recordId: `deal_${stage.toLowerCase()}`,
            at,
            orgId: TEST_ORG.id,
            data: dealEventData({ id: `deal_${stage.toLowerCase()}`, stage, amount: 120000, currency: "USD", pipeline: { name: "Renewals" }, contact }),
          });
        return [created, updated, deal("WON"), deal("LOST")];
      },
      // A person fixing by hand a field an Admetos agent's enrichment wrote (ADR 0056): the correction leaves as
      // claim.graded, through the outbox, from the provenance an agent's tool call records.
      claimEvents: async () => {
        const contact = { id: randomUUID(), userId: workspaceId, name: "Bo Enriched", email: null, company: "Enriched Co", title: "VP Sales", entityId: null, updatedAt: new Date() };
        db.t.contacts.push(contact);
        await withActingAgent("admetos:agt_enricher01", () =>
          recordProvenance({ recordType: "contact", recordId: contact.id, field: "title", source: "explorium", value: "VP Sales" }),
        );
        const person = db.t.identities[0]!.userId as string;
        const queued = await publishEnrichmentCorrection(client, {
          recordType: "contact", recordId: contact.id, tenantId: workspaceId, personUserId: person,
          before: contact, after: { title: "Head of Sales" },
        }, busConfig());
        if (!queued) throw new Error("claimEvents: the correction was not queued");
        return db.t.outbox.map((r) => r.envelope as Record<string, unknown>).filter((e) => String(e.type).endsWith(".claim.graded"));
      },
      // A person whose account is linked to Admetos corrects an agent's enrichment: the verdict names their subject (ADR 0061).
      linkedPersonClaimEvents: async (subject: string) => {
        const person = randomUUID();
        const before = new Set(db.t.outbox.map((r) => r.id));
        db.t.identities.push({ id: randomUUID(), issuer: busConfig()!.issuer, subject, userId: person, erasedAt: null });
        const contact = { id: randomUUID(), userId: workspaceId, name: "Cy Enriched", email: null, company: "Enriched Co", title: "CTO", entityId: null, updatedAt: new Date() };
        db.t.contacts.push(contact);
        await withActingAgent("admetos:agt_enricher01", () =>
          recordProvenance({ recordType: "contact", recordId: contact.id, field: "title", source: "explorium", value: "CTO" }),
        );
        const queued = await publishEnrichmentCorrection(client, {
          recordType: "contact", recordId: contact.id, tenantId: workspaceId, personUserId: person,
          before: contact, after: { title: "CEO" },
        }, busConfig());
        if (!queued) throw new Error("linkedPersonClaimEvents: the correction was not queued");
        return db.t.outbox.filter((r) => !before.has(r.id)).map((r) => r.envelope as Record<string, unknown>).filter((e) => String(e.type).endsWith(".claim.graded"));
      },
      // tools/list, as the org's gateway sees it with the owner's person token.
      mcpTools: async () => mcp(await iss.accessToken({ audience: AUDIENCE, scope: "context:read" }), (c) => c.listTools()),
      // Money leaves the org only when an agent buys credits or a plan (USDC over x402).
      spendingTools: ["buy_credits", "buy_plan"],
      // Scalar's own endpoint as each AI client reaches it (ADR 0058), with the owner's person token.
      mcpEndpoint: mcpEndpoint(() => iss.accessToken({ audience: AUDIENCE, scope: "context:read" })),
      // save_panel's declared inverse, run for real: save, observe with get_panel, delete_panel, observe again (ADR 0032).
      // The kit's runtime reads roundTrip; its vendored type declarations do not list it yet, hence the spread.
      ...withRoundTrip({
        arguments: async (tool) =>
          tool === "save_panel" ? { title: `Round trip ${randomUUID().slice(0, 8)}`, definition: normalizePanel(PRESETS.pipeline_by_stage.definition) } : undefined,
        call: async (tool, args) => {
          const token = await iss.accessToken({ audience: AUDIENCE, sub: "usr_test0001", scope: "context:write" });
          return mcp(token, (c) => c.callTool({ name: tool, arguments: args }));
        },
      }),
      // Every rule applies to Scalar. Supplying the option turns on full accounting.
      notApplicable: {},
    },
    { issuer: iss },
  );
  return { ok, results, tokenTraces, personRow };
}

/** The kit's roundTrip option, which its runtime reads before its type declarations name it. */
interface RoundTrip {
  arguments: (tool: string) => Promise<Record<string, unknown> | undefined>;
  call: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
}
const withRoundTrip = (roundTrip: RoundTrip): object => ({ roundTrip });

/**
 * AI client profiles (ADR 0058) Scalar's endpoint does not meet yet, each with
 * why. A decision, not a regression:
 * - chatgpt-cimd: Scalar's authorization server registers clients dynamically
 *   and reads no client ID metadata documents, so ChatGPT registers there
 *   (clients.chatgpt and clients.chatgpt-callback pass).
 */
const KNOWN_CLIENT_GAPS: Record<string, RegExp> = {
  "clients.chatgpt-cimd": /\/\.well-known\/(oauth-authorization-server|openid-configuration): does not advertise client_id_metadata_document_supported, so this client cannot name itself/g,
};

/** Every rule passes except a known client gap, and each gap fails for its stated reason and nothing else. */
function expectPassingBesidesKnownGaps(results: CheckResult[]) {
  expect(results.filter((r) => !r.ok && !(r.id in KNOWN_CLIENT_GAPS))).toEqual([]);
  for (const [id, problem] of Object.entries(KNOWN_CLIENT_GAPS)) {
    const result = results.find((r) => r.id === id);
    expect(result?.ok, id).toBe(false);
    expect(result!.detail!.replace(problem, "").replace(/[;\s]/g, ""), id).toBe("");
  }
}

describe("Admetos conformance", { timeout: 120_000 }, () => {
  it("passes every rule, and runs every rule", async () => {
    const { results } = await conformance();
    if (process.env.CONFORMANCE_VERBOSE) console.log(formatResults(results));
    expectPassingBesidesKnownGaps(results);
    // Every AI client profile and client tool rule runs against Scalar's own endpoint.
    for (const id of [...CLIENT_TOOL_RULES, ...CLIENT_PROFILE_RULES]) expect(results.find((r: CheckResult) => r.id === id)?.notApplicable, id).toBeUndefined();
    // The kit itself rules these out from the manifest: Scalar publishes no proposals, declares no quiet
    // watch, subscribes to neither teams nor the registry's holds, and no tool declares trusted output.
    // Anything else not applicable is a gap.
    expect(results.filter((r: CheckResult) => r.notApplicable !== undefined).map((r: CheckResult) => r.id).sort()).toEqual(
      [
        "lifecycle.team-footing-out-of-order",
        "policy.untrusted-output-declared",
        "proposals.events-valid",
        "registry.holds-declared",
        "registry.holds-honoured",
        "webhook.quiet-notice-idempotent",
      ].sort(),
    );
    expect(results.map((r: CheckResult) => r.id)).toEqual(RULE_IDS);
  });

  it("runs the same rules and lifecycle against the isolated site and its own issuer", async () => {
    const original = iss;
    const preview = await mockIssuer("https://accounts.preview.example");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", SALES_PREVIEW);
    vi.stubEnv("SCALAR_PREVIEW_ISSUER", preview.issuer);
    vi.stubEnv("ADMETOS_ISSUER", preview.issuer);
    vi.stubEnv("VERCEL_PROJECT_ID", undefined);
    iss = preview;
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== preview.issuer) throw new Error("Unexpected request outside the preview");
      if (url.pathname === "/.well-known/jwks.json") return Response.json(preview.publicJwks);
      if (url.pathname !== "/.well-known/openid-configuration") return new Response(null, {status:404});
      return Response.json({
        issuer: url.origin,
        authorization_endpoint: url.origin + "/oauth2/authorize",
        token_endpoint: url.origin + "/oauth2/token",
        jwks_uri: url.origin + "/.well-known/jwks.json",
        end_session_endpoint: url.origin + "/oauth2/end-session",
      });
    });
    try {
      const { results } = await conformance();
      expectPassingBesidesKnownGaps(results);
      expect(results.map((r) => r.id)).toEqual(RULE_IDS);
      expect(request).toHaveBeenCalled();
    } finally {
      request.mockRestore();
      iss = original;
      vi.stubEnv("SCALAR_PREVIEW_ISSUER", undefined);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE);
      vi.stubEnv("ADMETOS_ISSUER", original.issuer);
      resetKeyCaches();
    }
  });

  it("passes the reaction's trace rules when the oldest due row is a person's, not a delivery's", async () => {
    const { results, tokenTraces, personRow } = await conformance({ personRowOldest: true });
    if (process.env.CONFORMANCE_VERBOSE) console.log(formatResults(results));
    expectPassingBesidesKnownGaps(results);
    // The drain minted its token for that row, on the trace of the person's MCP call, which no delivery started.
    expect(personRow?.trace).toMatch(/^[0-9a-f]{32}$/);
    expect(tokenTraces.length).toBeGreaterThan(0);
    expect(tokenTraces[0]).toBe(personRow!.trace);
    expect(results.find((r: CheckResult) => r.id === "trace.inbound-continued")?.ok).toBe(true);
  });
});

describe("the MCP tools Scalar declares", () => {
  const manifest = JSON.parse(readFileSync(path.join(__dirname, "../public/.well-known/admetos-app.json"), "utf8"));

  it("are the manifest's mcp.tools, field for field", () => {
    expect(manifest.mcp.tools).toEqual(SCALAR_MCP_TOOLS);
  });

  it("are exactly the tools the endpoint lists, and say no less than the tools' own annotations", async () => {
    live.db = new FakeDb().client();
    // A token the endpoint accepts: an agent of a workspace mapped to the token's org.
    const db = live.db as ReturnType<FakeDb["client"]>;
    const ws = await db.user.create({ data: { clerkId: `admetos:${randomUUID()}`, accountType: "workspace", email: "" }, select: { id: true } });
    await db.admetosWorkspace.create({ data: { issuer: iss.issuer, orgId: TEST_ORG.id, workspaceId: ws.id } });
    const { tools } = await mcp(await iss.agentToken({ audience: AUDIENCE, scope: "context:read" }), (c) => c.listTools());
    const declared = new Map(SCALAR_MCP_TOOLS.map((t) => [t.name, t]));
    expect(tools.map((t) => t.name).sort()).toEqual([...declared.keys()].sort());
    for (const t of tools) {
      const d = declared.get(t.name)!;
      if (t.annotations?.destructiveHint) expect([t.name, d.effect]).toEqual([t.name, "destructive"]);
      if (t.annotations?.openWorldHint) expect([t.name, d.effect]).toEqual([t.name, "external"]);
      if (d.effect === "read") expect([t.name, t.annotations?.readOnlyHint]).toEqual([t.name, true]);
    }
  });
});

describe("the vendored conformance kit", () => {
  it("is the build its header names, unedited, with the exports these tests use", () => {
    const text = readFileSync(path.join(__dirname, "support/admetos-conformance/index.js"), "utf8");
    const header = text.match(/^(?:\/\/.*\n)+/)![0];
    const declared = /content-sha256: ([0-9a-f]{64})/.exec(header)?.[1];
    expect(/commit: [0-9a-f]{40}/.test(header)).toBe(true);
    // The header ends at the hash line; everything after it is the esbuild output the hash covers.
    const body = text.slice(text.indexOf("\n", text.indexOf("content-sha256:")) + 1);
    expect(createHash("sha256").update(body).digest("hex")).toBe(declared);
    expect(Object.keys(kit).sort()).toEqual(
      [
        "AGENT_TOKEN_RULES",
        "CONFORMANCE_TEAMS",
        "DELIVERY_TRACEPARENT",
        "ENDING_ORGS",
        "ENVELOPE_TRACEPARENT",
        "FAKE_TOKEN_TTL_SECONDS",
        "GOVERN_AGENT_STATUS_CHANGED",
        "LIFECYCLE_RULES",
        "OTHER_ORG_ID",
        "POLICY_RULES",
        "QUIET_SUBSCRIPTION",
        "REACTION_RULES",
        "RETIRING_KID",
        "REVOKED_AGENT",
        "RULE_GROUPS",
        "RULE_IDS",
        "RUNTIME_WORDS",
        "SIGNATURE_RULES",
        "SIGNATURE_WINDOW_SECONDS",
        "TEST_AGENT",
        "TEST_ORG",
        "TOKEN_RULES",
        "byCausation",
        "bySubject",
        "expandNotApplicable",
        "formatResults",
        "grantedScopes",
        "holdsAgents",
        "holdsSessions",
        "mockIssuer",
        "objectEventProblems",
        "orgClaim",
        "quietNotice",
        "recordingBus",
        "runConformance",
        "touchesRuntime",
        "untracedRequests",
        "fakeMessagingProvider",
        "fakeDirectConnector",
        "fakeConnectionsProvider",
        "checkMessagingProvider",
        "checkDeveloperEvent",
        "checkConnectionsProvider",
        "agentHoldNotice",
        "REGISTRY_RULES",
        "HELD_AGENT",
        "FAKE_MESSAGING_SECRET",
        "FAKE_LINES",
        "LINKED_SUBJECT",
        "authorizationResponseProblems",
        "checkMcpClient",
        "CLIENT_PROFILES",
        "CLIENT_PROFILE_RULES",
        "CLIENT_TOOL_RULES",
        "MODERN_PROTOCOL_VERSION",
        "MODERN_UNSUPPORTED_VERSION_CODE",
        "DEFAULT_DELIVERY_POLICY",
        "DELIVERY_RULES",
        "DeadLetter",
        "checkDelivery",
        "claimDelivery",
        "isDue",
        "newDelivery",
        "publishVerdict",
        "redriveDelivery",
        "retryDelayMs",
        "settleDelivery",
      ].sort(),
    );
  });
});
