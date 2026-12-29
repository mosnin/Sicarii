// This scenario runs from the Admetos e2e workspace. See verify.mjs.
import { httpBusPublisher } from "@admetos/accounts/src/outbox.js";
import { handleQueue } from "@admetos/events/src/queue.js";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { it, expect } from "vitest";
import {reviewJourney} from "./review.mjs";
import { directConnector } from "./connector.mjs";
import { outcomeJourney } from "./outcomes.mjs";
import { workbookJourney, poggleJourney } from "./workbook.mjs";
import { discoverScalarTools } from "./discovery.mjs";
import { scalarReads } from "./conditional-reads.mjs";
import { createLocalJWKSet } from "jose";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  WEBHOOK_SIGNATURE_HEADER,
  APP_ROLE,
  RESEARCH_AUDIENCE,
  BILLING_AUDIENCE,
  researchPrices,
  EVENTS_AUDIENCE,
  MCP_AUDIENCE,
  MCP_ORIGIN,
} from "@admetos/contracts";
import {
  appToken,
  eventsClient,
  verifyWebhook,
  createEvent,
  admetosVerifier,
  memoryProvider,
  mintAgentToken,
} from "@admetos/sdk";
import {
  Browser,
  ISSUER,
  follow,
  location,
  queryOf,
  consent,
  manifest,
  operatorBrowser,
  registerThroughPage,
  setup,
  signInWithCode,
  lastLink,
  person,
} from "@admetos/accounts/test/helpers.js";
import { installationGrant, removedInstallationGrant } from "@admetos/accounts/src/installations.js";
import { createApp as createBus } from "@admetos/events/src/app.js";
import { importSecretKey } from "@admetos/events/src/secrets.js";
import { testD1 } from "@admetos/events/test/d1.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { memoryApprovals } from "@admetos/mcp/src/govern.js";
import { memoryWaitpoints } from "@admetos/mcp/src/waitpoint.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";

import { createApp as createResearch } from "../../../apps/research/src/app.js";
import { httpMeter } from "../../../apps/research/src/meter.js";
import { localMail } from "./mail.mjs";
import { localCatalog } from "./treg.mjs";
import { testD1 as researchD1 } from "../../../apps/research/test/d1.js";
import { X402 as testPayments } from "../../../apps/billing/test/harness.js";
import { mockFacilitator } from "../../../apps/billing/src/x402.js";
import { testD1 as billingD1 } from "../../../apps/billing/test/d1.js";
import { createApp as createBilling } from "../../../apps/billing/src/app.js";
import { importLegacy } from "../../../apps/billing/src/topups.js";
import { readWallet } from "../../../apps/billing/src/wallet.js";
const gatewayBase = process.env.SCALAR_LAB_MOUNT === "1" ? ISSUER + "/mcp/workspaces" : MCP_ORIGIN;
const billingUrl = "https://billing.test";
const eventsUrl = "https://events.test";
const researchUrl = "https://research.test";
const root = process.env.SCALAR_LAB_ROOT;
const fixture = process.env.SCALAR_LAB_DB;
const config = JSON.parse(readFileSync(join(root, "public/.well-known/admetos-app.json"), "utf8"));
const key = () => randomBytes(32).toString("base64");
const agent = { id: "agt_scalar_0001", name: "Sales research" };
const me = "seller@example.invalid";
const log = (name, result) => console.log("LAB", name, JSON.stringify(result));

async function meteredResearch({ install, jwks, accountsFetch }) {
  const client = await install(
    manifest({
      id: "research",
      firstParty: true,
      scopes: ["openid", "org:read", "events:publish", "wallet:charge"],
    }),
  );
  const bill = billingD1();
  const billVerifier = admetosVerifier({ issuer: ISSUER, audience: BILLING_AUDIENCE, jwks });
  const billing = createBilling({
    db: bill.d1,
    verify: (token) => billVerifier.verifyAccessToken(token),
    x402: {...testPayments,publicUrl:billingUrl},
    facilitator: mockFacilitator(),
    card: null,
    importApps: ["scalar"],
    operators: [],
  });
  const meter = httpMeter({
    issuer: ISSUER,
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    billingUrl,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.origin === ISSUER) return accountsFetch(input, init);
      if (url.origin === billingUrl) return billing.request(url.toString(), init);
      throw new Error("No network in lab");
    },
  });
  const catalog = localCatalog();
  const researchVerifier = admetosVerifier({ issuer: ISSUER, audience: RESEARCH_AUDIENCE, jwks });
  const researchDb = researchD1();
  const { app: research } = createResearch({
    db: researchDb.d1,
    provider: null,
    catalog,
    meter,
    prices: researchPrices(),
    webhookUrl: researchUrl + "/v1/webhooks/parallel",
    webhookSecret: null,
    verify: async (token) => {
      const claims = await researchVerifier.verifyAccessToken(token);
      const kind = claims.org.role === APP_ROLE ? "app" : "person";
      return {
        org: claims.org.id,
        app: claims.app ?? null,
        scopes: claims.scope.split(/\s+/).filter(Boolean),
        kind,
        id: kind === "app" ? (claims.app ?? claims.sub) : claims.sub,
        agentId: null,
      };
    },
  });
  return {
    catalog,billing,web:[],
    research,
    read: (orgId) => readWallet(bill.d1, orgId),
    fund: (orgId) =>
      importLegacy(
        bill.d1,
        { orgId, app: "scalar" },
        { idempotencyKey: "lab_credits", legacyWalletId: "synthetic", micros: 200000 },
        Date.now(),
      ),
  };
}
async function setupPlatform() {
  const env = await setup({ mcpOrigin: gatewayBase });
  const accountsFetch = (input, init) => Promise.resolve(env.app.request(String(input), init));
  const jwks = createLocalJWKSet(await (await accountsFetch(ISSUER + "/.well-known/jwks.json")).json());
  const { d1 } = testD1();
  const queueItems = [];
  const queue = {
    async send(message) {
      queueItems.push(message);
    },
    async sendBatch(list) {
      for (const msg of list) queueItems.push(msg.body);
    },
  };
  const realtime = memoryProvider();
  const verifier = admetosVerifier({ issuer: ISSUER, audience: EVENTS_AUDIENCE, jwks });
  const busKey = key();
  const secretKey = () => importSecretKey(busKey);
  const db = (await env.auth.$context).adapter;
  const installations = {
    grant: (orgId, app) => installationGrant(db, orgId, app),
    removedGrant: (orgId, app, id) => removedInstallationGrant(db, orgId, app, id),
  };
  const bus = createBus({
    db: d1,
    queue,
    realtime,
    verify: (t) => verifier.verifyAccessToken(t),
    secretKey,
    installations,
  });
  const operator = await operatorBrowser(env);
  const install = (m) => registerThroughPage(env, m, { browser: operator });
  const govern = await install(
    manifest({
      id: "govern",
      firstParty: true,
      scopes: ["openid", "profile", "email", "offline_access", "org:read", "agents:read", "agents:act"],
    }),
  );
  const gatewayClient = await install(manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const tellme = await install(
    manifest({ id: "tellme", firstParty: true, scopes: ["openid", "org:read", "events:publish"] }),
  );
  const marketer = await install(
    manifest({
      id: "marketer",
      firstParty: true,
      scopes: ["openid", "org:read", "events:subscribe"],
      subscribes: shared,
    }),
  );
  const economy = await meteredResearch({ install, jwks, accountsFetch });
  const scalar = await install(config);
  expect(scalar.appId).toBe("scalar");
  log("manifest", { tools: config.mcp.tools.length, subscriptions: config.events.subscribes.length });
  const owner = new Browser(env);
  const login = await signInWithCode(env, owner, me, { name: "Morgan" });
  await follow(owner, location(login));
  const makeOrg = async (slug) => {
    const r = await owner.post("/orgs", { name: "Lab " + slug, slug });
    expect(r.status).toBe(303);
    const orgId = env.sqlite.prepare('select "id" from "organization" where "slug" = ?').get(slug).id;
    for (const app of ["govern", "scalar", "tellme", "marketer"]) {
      const response = await owner.post("/install", { app, organizationId: orgId });
      expect(response.status).toBe(303);
    }
    return orgId;
  };
  const orgId = await makeOrg("northwind");
  const second = await makeOrg("saltwater");
  return {
    operator,
    tellme,
    marketer,
    economy,
    env,
    accountsFetch,
    jwks,
    govern,
    gatewayClient,
    scalar,
    owner,
    orgId,
    second,
    bus,
    queueItems,
    queue,
    realtime,
    secretKey,
    installations,
    d1,
  };
}

async function listener(fn) {
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const part of req) chunks.push(part);
      const headers = new Headers(req.headers);
      headers.delete("host");
      headers.delete("content-length");
      const init = { method: req.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) };
      const reply = await fn(req.url, init);
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      return res.end(Buffer.from(await reply.arrayBuffer()));
    } catch (e) {
      console.error("Lab router failure", e.name);
      res.writeHead(500);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}
const hostOf = (srv) => "http://127.0.0.1:" + srv.address().port;
async function launch(w) {
  const { parse } = await import(join(root, "workers/telemetry/parse.ts"));
  const mail = localMail();
  const traceCheck = { accepted: 0, rejected: 0, largest: 0 };
  const spans = [];
  const router = await listener(async (path, init) => {
    if (path.startsWith("/inbox/") || path.startsWith("/registrar/")) return mail.request(path, init);
    if (path.startsWith("/accounts/")) return w.accountsFetch(ISSUER + path.slice(9), init);
    if(path.startsWith("/billing/"))return w.economy.billing.request(billingUrl+path.slice(8),init);
    if(path==="/web/search"){
      const {query}=JSON.parse(init.body.toString());
      w.economy.web.push(query);
      return Response.json({results:query==="known"?[{title:"Fixture",url:"https://example.test",content:"Single result"}]:[]});
    }
    if (path.startsWith("/events/")) return w.bus.request(eventsUrl + path.slice(7), init);
    if (path.startsWith("/research/")) return w.economy.research.request(researchUrl + path.slice(9), init);
    if (path.startsWith("/collector/")) {
      const msg = JSON.parse(init.body.toString());
      const points = parse(msg, "preview");
      if (!points) {
        traceCheck.rejected++;
        return new Response(null, { status: 400 });
      }
      traceCheck.accepted++;
      traceCheck.largest = Math.max(traceCheck.largest, points.length);
      spans.push(...msg.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans)));
      return Response.json({});
    }
    return new Response(null, { status: 404 });
  });
  const reserve = await listener(() => new Response(""));
  const app = hostOf(reserve);
  const port = String(reserve.address().port);
  reserve.close();
  const url = "postgresql://scalar@localhost:54213/postgres?host=" + encodeURIComponent(fixture);
  const isolated = {
    PATH: process.env.PATH,
    HOME: fixture,
    TMPDIR: fixture,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    DO_NOT_TRACK: "1",
    SCALAR_LAB_ROUTER: hostOf(router),
    SCALAR_LAB_DB: fixture,
    POSTGRES_PRISMA_URL: url,
    POSTGRES_URL_NON_POOLING: url,
    SCALAR_LIVE_POSTGRES_URL: url,
    NEXT_PUBLIC_APP_URL: config.homepage,
    ADMETOS_ISSUER: ISSUER,
    ADMETOS_CLIENT_ID: w.scalar.clientId,
    ADMETOS_CLIENT_SECRET: w.scalar.clientSecret,
    ADMETOS_EVENTS_URL: eventsUrl,
    ADMETOS_WEBHOOK_SECRET_KEY: key(),
    SCALAR_RESEARCH_CACHE_KEY: key(),
    MAILBOX_SECRET_KEY: key(),
    SCALAR_LAB_ORG: w.orgId,
    SCALAR_REGISTRAR_TOKEN: "test-registrar",
    SCALAR_REGISTRAR_ACCOUNT: "lab",
    MAIL_OAUTH_STATE_SECRET: key(),
    OAUTH_CONSENT_SECRET: key(),
    MCP_OAUTH_SECRET: key(),
    RESEARCH_URL: researchUrl,
    ADMETOS_BILLING_URL:billingUrl,
    TAVILY_API_KEY:"local-only",
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.test",
    OTEL_TRACES_SAMPLER_ARG: "1",
  };
  const jobs = async () => {
    try {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          "--import",
          join(root, "scripts/admetos-lab/transport.mjs"),
          join(root, "scripts/admetos-lab/jobs.mjs"),
        ],
        { cwd: root, env: isolated, timeout: 30000 },
      );
      const result = stdout.split("\n").find((s) => s.startsWith("JOB "));
      return JSON.parse(result.slice(4));
    } catch (err) {
      const reason = String(err.stderr).match(/(?:Error|failed)[^\n]{0,135}/i)?.[0];
      throw new Error(
        "Local job failed: " + (reason?.replace(/[A-Za-z0-9._-]{24,}/g, "[id]") ?? "no output"),
      );
    }
  };
  const child = spawn(
    process.execPath,
    [
      "--import",
      join(root, "scripts/admetos-lab/transport.mjs"),
      join(root, "node_modules/next/dist/bin/next"),
      "start",
      "-H",
      "127.0.0.1",
      "-p",
      port,
    ],
    {
      cwd: root,
      env: isolated,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const errors = [];
  child.stdout.resume();
  child.stderr.on("data", (chunk) => {
    const safe = String(chunk).match(
      /(?:sign-in refused|callback failed|subscription|discovery|ECONNREFUSED|PrismaClient|failed|Error)[^\n]{0,100}/i,
    );
    if (safe) errors.push(safe[0].replace(/[A-Za-z0-9._-]{24,}/g, "[id]"));
  });
  const call = (path, init = {}) => fetch(app + path, { ...init, redirect: "manual" });
  async function stop() {
    const closed = once(router, "close");
    router.close();
    router.closeAllConnections();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      const terminate = setTimeout(() => child.kill("SIGKILL"), 4000);
      terminate.unref();
      try {
        await exited;
      } finally {
        clearTimeout(terminate);
      }
    }
    await closed;
  }
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) break;
    try {
      if ((await call("/.well-known/admetos-app.json")).ok)
        return { app, call, stop, jobs, spans, traceCheck, errors, mail: mail.state };
    } catch {}
    await delay(100);
  }
  await stop();
  throw new Error("Next server unavailable");
}

function cookies(res) {
  return res.headers
    .getSetCookie()
    .map((s) => s.split(";")[0])
    .join("; ");
}
async function productLaunch(w) {
  const page = await w.owner.fetch("/dashboard/products/scalar?org=northwind");
  const html = page.ok ? await page.text() : "";
  const start = "/api/auth/admetos/login?org_hint=" + encodeURIComponent(w.orgId) + "&redirect_url=%2Fsales";
  const card = html.includes("Open Sales desk");
  if (card) expect(html.replaceAll("&amp;", "&")).toContain(config.homepage + start);
  log("launch", { card, selectedOrganization: true, gatewayPath: new URL(gatewayBase).pathname });
  if (!card || !process.env.SCALAR_LAB_CHROMIUM) return { start };
  const css = {};
  for (const match of html.matchAll(/href="(\/assets\/[a-z0-9-]+\.css)"/g)) {
    const res = await w.owner.fetch(match[1]);
    if (res.ok && res.headers.get("content-type")?.startsWith("text/css")) css[match[1]] = await res.text();
    else css[match[1]] = readFileSync(join(process.env.SCALAR_LAB_ACCOUNTS, "public", match[1]), "utf8");
  }
  const fontResponse = await w.owner.fetch("/assets/geist-latin.woff2");
  const font = fontResponse.ok ? Buffer.from(await fontResponse.arrayBuffer()).toString("base64") : null;
  const logo = readFileSync(join(process.env.SCALAR_LAB_ACCOUNTS, "public/brand-mark-96.png"), "base64");
  return { start, card: { html, css, logo, font, href: config.homepage + start } };
}

async function signIn(w, application, orgId, switching = false, pick, admin = true, launchPath) {
  const start = await application.call(
    launchPath ??
      "/api/auth/admetos/login?redirect_url=%2Fsales" +
        (switching ? "&switch=1" : "") +
        (pick ? "&workspace=" + pick.id : ""),
    pick ? { headers: { cookie: pick.session } } : {},
  );
  expect(start.status).toBe(303);
  const url = start.headers.get("location");
  expect(new URL(url).origin).toBe(ISSUER);
  if (pick || launchPath) expect(new URL(url).searchParams.get("org_hint")).toBe(orgId);
  const flow = cookies(start);
  let next = await follow(w.owner, url);
  for (let i = 0; i < 5 && new URL(next.url).origin === ISSUER; i++) {
    const path = new URL(next.url).pathname;
    if (path === "/select-org") {
      next = await follow(
        w.owner,
        location(
          await w.owner.post("/select-org", { organizationId: orgId, oauth_query: queryOf(next.url) }),
        ),
      );
    } else if (path === "/consent") {
      next = await follow(w.owner, await consent(w.owner, next.url));
    } else throw new Error("Unexpected account page " + path);
  }
  const dest = new URL(next.url);
  expect(dest.pathname).toBe("/api/auth/admetos/callback");
  const callback = await application.call(dest.pathname + dest.search, { headers: { cookie: flow } });
  expect(callback.status).toBe(303);
  expect(new URL(callback.headers.get("location")).pathname).toBe("/sales");
  const session = cookies(callback);
  const get = async (path = "/api/sales") => {
    const r = await application.call(path, { headers: { cookie: session } });
    expect(r.status).toBe(200);
    return r.json();
  };
  const result = await get();
  expect(result.admin).toBe(admin);
  const post = async (action, data, path = "/api/sales") => {
    const r = await application.call(path, {
      method: "POST",
      headers: { cookie: session, "content-type": "application/json", origin: config.homepage },
      body: JSON.stringify(path === "/api/sales" ? { action, data } : data),
    });
    return { status: r.status, body: await r.json() };
  };
  return { get, session, post };
}

function gateway(w, app, policy = memoryPolicy(), approvalPort = {}) {
  const service = createGateway({
    origin: gatewayBase,
    issuer: ISSUER,
    verify: gatewayTokenVerifier({ issuer: ISSUER, jwks: w.jwks }),
    accounts: httpAccounts({
      issuer: ISSUER,
      clientId: w.gatewayClient.clientId,
      clientSecret: w.gatewayClient.clientSecret,
      fetch: w.accountsFetch,
    }),
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== config.homepage) throw new Error("Unregistered app");
      return app.call(url.pathname + url.search, init);
    },
    resolve: async () => ["93.184.216.34"],
    policy,
    ...approvalPort,
  });
  const rpc = async (token, method, params = {}, slug = "northwind") => {
    const res = await service.fetch(
      new Request(gatewayBase + "/" + slug, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer " + token,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    if (res.status !== 200) return { status: res.status };
    const result = await res.json();
    return { status: res.status, ...result };
  };
  rpc.local = (init) => service.fetch(new Request(gatewayBase + "/northwind",init));
  return rpc;
}
const shared = [
  "deal.won",
  "deal.lost",
  "deal.corrected",
  "deal.reopened",
  "response.attributed",
  "opportunity.reviewed",
].map((s) => "com.admetos.scalar." + s);
async function handoff(w, app, seller, tool) {
  const first = await app.jobs();
  expect(first.created).toBe(config.events.subscribes.length);
  const access = async (client, scopes) =>
    (
      await appToken({
        issuer: ISSUER,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        org: w.orgId,
        resource: EVENTS_AUDIENCE,
        scopes,
        fetch: w.accountsFetch,
      })
    ).access_token;
  const receive = await access(w.marketer, ["events:subscribe"]);
  const endpoint = "https://marketer.example.com/events";
  const secrets = new Map();
  for (const filter of shared) {
    const r = await w.bus.request("/v1/subscriptions", {
      method: "POST",
      headers: { authorization: "Bearer " + receive, "content-type": "application/json" },
      body: JSON.stringify({ filter, endpoint }),
    });
    expect(r.status).toBe(201);
    secrets.set(filter, (await r.json()).secret);
  }
  const received = [];
  const signed = [];
  const accepted = [];
  const dispatch = async (input, init) => {
    const url = new URL(String(input));
    const request = new Request(String(input), init);
    const body = await request.text();
    if (url.origin === config.homepage) {
      const deliver = () => app.call(url.pathname, { method: "POST", headers: request.headers, body });
      const r = await deliver();
      accepted.push(r.status);
      if (r.ok) {
        const duplicate = await deliver();
        accepted.push(duplicate.status);
      }
      return r;
    }
    if (url.href !== endpoint) throw new Error("Unexpected destination");
    const event = JSON.parse(body);
    await verifyWebhook(secrets.get(event.type), body, request.headers.get(WEBHOOK_SIGNATURE_HEADER));
    received.push(event);
    signed.push({
      body,
      signature: request.headers.get(WEBHOOK_SIGNATURE_HEADER),
      key: secrets.get(event.type),
    });
    return new Response(null, { status: 204 });
  };
  async function deliverAll() {
    let retries = 0;
    for (let i = 0; i < 20 && w.queueItems.length; i++) {
      const messages = w.queueItems.splice(0).map((body) => ({
        body,
        attempts: 1,
        ack() {},
        retry() {
          retries++;
        },
      }));
      await handleQueue(
        { messages },
        {
          db: w.d1,
          queue: w.queue,
          realtime: w.realtime,
          fetch: dispatch,
          resolve: async () => ["93.184.216.34"],
          secretKey: w.secretKey,
          installations: w.installations,
        },
      );
    }
    expect(retries).toBe(0);
    expect(w.queueItems).toHaveLength(0);
  }
  const token = await access(w.tellme, ["events:publish"]);
  const send = eventsClient({
    baseUrl: eventsUrl,
    token,
    fetch: (url, init) => w.bus.request(String(url), init),
  });
  const report = (id, data) =>
    createEvent({
      source: "adm://tellme",
      type: "com.admetos.tellme.response.submitted",
      subject: "urn:admetos:tellme:response:" + id,
      orgid: w.orgId,
      actortype: "system",
      actorid: "tellme",
      data,
    });
  const producer =
    process.env.SCALAR_LAB_TELLME && (await import(/* @vite-ignore */ process.env.SCALAR_LAB_TELLME));
  const reference = "94fe3c28-dcfb-43d8-8322-a8e19628351f";
  function response(id, share, allow) {
    if (!producer)
      return report(
        id,
        share
          ? {
              respondent: { name: "Alex Green", email: "alex@acme.test", company: "Acme" },
              ...(allow
                ? { attribution: { reference, purpose: "attribution", granted: true, policyVersion: "v1" } }
                : {}),
            }
          : { object: { title: "Private response" } },
      );
    const formId = "salespilot";
    const config = JSON.stringify({ [formId]: { orgId: w.orgId, reference, policyVersion: "v1" } });
    const field = {
      key: producer.ATTRIBUTION_KEY,
      label: producer.ATTRIBUTION_LABEL,
      type: "multiple_choice",
      required: false,
      options: ["Yes", "No"],
    };
    const choice = (value) => producer.campaignChoice(config, formId, field, value);
    const saved = choice(allow ? "Yes" : "No");
    const current = choice("Yes");
    expect(producer.matchesChoice(saved, current, w.orgId)).toBe(allow);
    expect(producer.matchesChoice(saved, current, "org_another")).toBe(false);
    expect(producer.matchesChoice(saved, { ...current, policyVersion: "v2" }, w.orgId)).toBe(false);
    const { subject, data } = producer.responseSubmittedData({
      submissionId: id,
      formId,
      formTitle: "Contact request",
      completedAt: Date.now(),
      shareRespondent: share,
      answers: [
        { fieldKey: "email", type: "email", label: "Email", value: "alex@acme.test" },
        { fieldKey: "full_name", type: "short_text", label: "Name", value: "Alex Green" },
        { fieldKey: "company", type: "short_text", label: "Company", value: "Acme" },
        { fieldKey: "notes", type: "short_text", label: "Notes", value: "PRIVATE RESPONSE" },
      ],
      campaignGrant: producer.matchesChoice(saved, current, w.orgId) ? saved : undefined,
    });
    const envelope = report(id, data);
    expect(envelope.subject).toBe(subject);
    expect(envelope.type).toBe(producer.RESPONSE_SUBMITTED);
    expect(Boolean(data.respondent)).toBe(share);
    expect(Boolean(data.attribution)).toBe(share && allow);
    expect(JSON.stringify(data)).not.toContain("PRIVATE RESPONSE");
    return envelope;
  }
  await send.publish(response("private", false, true));
  await deliverAll();
  expect(await tool("list_contacts", {})).toHaveLength(0);
  await send.publish(response("sharedonly", true, false));
  await deliverAll();
  expect(await tool("list_contacts", { query: "alex@acme.test" })).toHaveLength(1);
  await send.publish(response("shared", true, true));
  await deliverAll();
  expect(accepted).toEqual([200, 200, 200, 200, 200, 200]);
  log("tellme", { builder: producer ? "repository" : "fixture", responses: 3, deliveries: 6, contacts: 1 });
  const contacts = await tool("list_contacts", { query: "alex@acme.test" });
  expect(contacts).toHaveLength(1);
  const pipelineId = (await tool("create_pipeline", { name: "Expansion" })).id;
  expect((await tool("add_to_pipeline", { pipelineId, contactIds: [contacts[0].id] })).added).toBe(1);
  const entryId = (await tool("get_pipeline", { id: pipelineId })).entries[0].id;
  const route = "/api/opportunities/" + entryId + "/review";
  const options = await seller.get(route);
  expect(options.responses).toHaveLength(1);
  const input = { expectedRevision: 0, decision: "pending", fit: false, responseId: options.responses[0].id };
  expect((await seller.post("review", input, route)).status).toBe(201);
  expect((await seller.post("review", input, route)).status).toBe(409);
  for (const patch of [
    { stage: "WON", amount: 250000, currency: "USD" },
    { amount: 240000, currency: "USD" },
    { stage: "ENGAGING" },
    { stage: "LOST" },
  ]) {
    await tool("update_pipeline_entry", { entryId, pipelineId, ...patch });
  }
  const out = await app.jobs();
  log("outbox", out);
  expect(out.dropped + out.retried).toBe(0);
  expect(out.kept).toBe(config.events.subscribes.length);
  await deliverAll();
  expect(received).toHaveLength(6);
  expect(new Set(received.map((e) => e.type))).toEqual(new Set(shared));
  expect(received.every((e) => e.orgid === w.orgId && e.source === "adm://scalar")).toBe(true);
  const deals = received
    .filter((e) => e.type.includes(".deal."))
    .sort((a, b) => a.data.revision - b.data.revision);
  expect(deals.map((e) => e.type.split(".").pop())).toEqual(["won", "corrected", "reopened", "lost"]);
  expect(deals[1].data.amount).toBe(240000);
  expect(deals[1].data.closedAt).toBe(deals[0].data.closedAt);
  expect(new Set(deals.map((d) => d.data.revision)).size).toBe(4);
  expect(new Set(received.map((e) => e.id)).size).toBe(6);
  const marketer = process.env.SCALAR_LAB_MARKETER;
  if (marketer) {
    // Original bytes and one-time, in-memory lab keys travel over a pipe.
    const consumer = spawn(
      join(marketer, ".venv", "bin", "python"),
      [
        "-m",
        "pytest",
        "-s",
        "-q",
        "--tb=short",
        "tests/integration/test_pg_revenue.py::test_admetos_bus_from_scalar",
      ],
      {
        cwd: marketer,
        env: {
          HOME: fixture,
          TMPDIR: fixture,
          PATH: process.env.PATH,
          SCALAR_ISOLATED_BUS: "1",
          MARKETER_DATABASE_URL: process.env.MARKETER_DATABASE_URL,
          PYTHONDONTWRITEBYTECODE: "1",
        },
        timeout: 50000,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const finished = once(consumer, "close");
    let failure = "";
    consumer.stdout.on("data", (part) => {
      failure += String(part).slice(-4000);
    });
    consumer.stderr.resume();
    consumer.stdin.on("error", () => {});
    consumer.stdin.end(JSON.stringify(signed));
    const [code] = await finished;
    if (code !== 0 || !failure.includes("1 passed")) {
      const reason = failure
        .split("\n")
        .filter((s) => /^E\s+|^FAILED|Error:/.test(s))
        .join(" ")
        .slice(0, 200)
        .replace(/[A-Za-z0-9._-]{18,}/g, "[id]");
      throw new Error("Marketer declined the handoff. " + reason);
    }
    log("marketer", { originalSignatures: 6, repeats: 6, order: "reversed", current: "lost", touches: 1 });
  }
  w.deliverAll = deliverAll;
  log("commercial", {
    privateIgnored: true,
    replayedForms: accepted.length / 2,
    contacts: 1,
    revisionConflict: true,
    deliveries: received.length,
    ordered: true,
  });
}

it("runs a signed Scalar project through Accounts and the Admetos MCP gateway", async () => {
  const w = await setupPlatform();
  const app = await launch(w);
  try {
    const launchPath = await productLaunch(w);
    for (const hints of [
      "org_hint=bad",
      "org_hint=" + w.orgId + "&org_hint=" + w.second,
      "org_hint=" + w.orgId + "&workspace=other",
    ]) {
      const refused = await app.call("/api/auth/admetos/login?" + hints);
      expect(new URL(refused.headers.get("location")).searchParams.get("error")).toBe("admetos_workspace");
    }
    const seller = await signIn(w, app, w.orgId, false, undefined, true, launchPath.start);
    log("human", { login: true, admin: true });
    log("connector", await directConnector(app,seller.session,config.homepage));
    const issueGrant = (principal=agent) => mintAgentToken({
        issuer: ISSUER,
        clientId: w.govern.clientId,
        clientSecret: w.govern.clientSecret,
        org: "northwind",
        agent: principal,
        resource: MCP_AUDIENCE,
        fetch: w.accountsFetch,
      });
    const grant=await issueGrant();
    const token=grant.access_token;
    // The sales agent is deliberately revoked midway through the run.
    // An independent reader tests expiry and workspace binding.
    const reader={id:"agt_scalar_0002",name:"Sales observer"};
    const observer=await issueGrant(reader);
    const expires=Date.now()+observer.expires_in*1000;
    expect(grant.expires_in).toBeGreaterThan(0);
    const rpc = gateway(w, app);
    const init=await rpc(token,"initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"scalar-lab",version:"1"}});
    const supportsReads=Boolean(init.result?._meta?.["com.admetos/workspace"]);
    if(process.env.SCALAR_LAB_REQUIRE_READS==="1")expect(supportsReads).toBe(true);
    const names = [];
    const encoding = process.env.SCALAR_LAB_TOKENIZER
      ? createRequire(import.meta.url)(process.env.SCALAR_LAB_TOKENIZER).getEncoding("o200k_base")
      : null;
    const countTokens = (value) => (encoding ? encoding.encode(JSON.stringify(value)).length : 0);
    let fullTokens = 0;
    let cursor;
    let pages = 0;
    let fullBytes = 0;
    do {
      const all = await rpc(token, "tools/list", cursor ? { cursor } : {}, "northwind/all");
      const tools = all.result.tools;
      names.push(...tools.map((t) => t.name));
      cursor = all.result.nextCursor;
      fullBytes += Buffer.byteLength(JSON.stringify(tools));
      fullTokens += countTokens(tools);
      expect(++pages).toBeLessThan(10);
    } while (cursor);
    if (process.env.SCALAR_LAB_FILTER === "1") {
      const selected = await rpc(token, "initialize", {
        protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"scalar-host",version:"1"}
      },"northwind/all");
      const subset=await discoverScalarTools({
        workspace:{id:w.orgId,slug:"northwind"},initializeResult:selected.result,
        names:["sales_work","sales_operations","sales_outbox","not_installed"],
        listTools:async params=>(await rpc(token,"tools/list",params,"northwind/all")).result
      });
      expect(subset.tools.map(t=>t.name)).toEqual(["scalar_sales_work","scalar_sales_operations","scalar_sales_outbox"]);
      expect(subset.unavailable).toEqual(["not_installed"]);
      const subsetBytes=Buffer.byteLength(JSON.stringify(subset.tools));
      const subsetTokens=countTokens(subset.tools);
      expect(subsetBytes).toBeLessThan(fullBytes/10);
      if(encoding) expect(subsetTokens).toBeLessThan(fullTokens/10);
      log("selected-tools",{tools:subset.tools.length,unavailable:subset.unavailable.length,subsetBytes,subsetTokens});
    }
    const compact = (await rpc(token, "tools/list")).result.tools;
    const compactBytes = Buffer.byteLength(JSON.stringify(compact));
    const local = names.filter((n) => n.startsWith("scalar_"));
    log("discovery", {
      pages,
      scalar: local.length,
      total: names.length,
      compact: compact.length,
      compactBytes,
      fullBytes,
    });
    expect(new Set(local)).toEqual(new Set(config.mcp.tools.map((t) => "scalar_" + t.name)));
    const invoke = async (name, args) => (await rpc(token, "tools/call", { name, arguments: args })).result;
    const search = await invoke("admetos_search", { app: "scalar", query: "sales_work", limit: 4 });
    expect(JSON.stringify(search.content)).toContain("scalar_sales_work");
    const definition = await invoke("admetos_describe", { name: "scalar_sales_work" });
    expect(JSON.stringify(definition.content)).toContain("projectId");
    expect(compactBytes).toBeLessThan(fullBytes / 4);
    if (encoding) {
      const compactTokens = countTokens(compact);
      const lookupTokens = countTokens(search.content) + countTokens(definition.content);
      // Compare schema and content arrays only. Model wrappers, tool use
      // charges, caching and the results of performing work vary by client.
      log("tokens", { encoding: "o200k_base", fullTokens, compactTokens, lookupTokens });
      expect(compactTokens + lookupTokens).toBeLessThan(fullTokens / 4);
    }
    const initial = await invoke("admetos_call", { name: "scalar_sales_work", arguments: {} });
    expect(initial.isError).not.toBe(true);
    const workflow = await invoke("admetos_call", {
      name: "scalar_sales_guide",
      arguments: { query: "sales_claim" },
    });
    expect(workflow.isError).not.toBe(true);
    expect(JSON.stringify(workflow.content)).toContain("scalar-fleet");
    const instructions = await invoke("admetos_call", {
      name: "scalar_sales_guide",
      arguments: { slug: "scalar-fleet" },
    });
    expect(instructions.isError).not.toBe(true);
    expect(JSON.stringify(instructions.content)).toContain("sales_report");
    const deny = gateway(
      w,
      app,
      memoryPolicy({ rule: () => ({ decision: "deny", reasons: [{ code: "policy.denied" }] }) }),
    );
    const refused = await deny(token, "tools/call", {
      name: "scalar_sales_project",
      arguments: { key: "blocked", name: "Must not exist", slots: 1 },
    });
    expect(refused.error.data.decision).toBe("deny");
    expect((await seller.get()).projects).toHaveLength(0);
    expect(names).toContain("scalar_sales_work");
    const tool = async (name, args) => {
      const r = await rpc(token, "tools/call", { name: "scalar_" + name, arguments: args });
      if (r.error || r.result?.isError || !r.result?.content)
        throw new Error("Gateway refused " + name + " " + (r.error?.message ?? r.status));
      return JSON.parse(r.result.content[0].text);
    };
    const project = await tool("sales_project", { key: "first", name: "Research pilot", slots: 1 });
    const projectId = project.id;
    const input = { projectId, tasks: [{ key: "first", title: "Verify employer domain", kind: "research" }] };
    expect((await tool("sales_enqueue", input)).added).toBe(1);
    expect((await tool("sales_enqueue", input)).added).toBe(0);
    const t = (await tool("sales_claim", { projectId, count: 1 })).tasks[0];
    const finish = {
      projectId,
      taskId: t.id,
      revision: t.revision,
      state: "done",
      result: "Reviewed employer domain",
    };
    await tool("sales_finish", finish);
    await tool("sales_finish", finish);
    const state = await seller.get("/api/sales?projectId=" + projectId);
    expect(state.counts.done).toBe(1);
    const flow = (await tool("sales_project", { key: "graph", name: "Evidence path", slots: 3 })).id;
    const chain = [
      {
        key: "review",
        title: "Review the evidence",
        kind: "review",
        dependsOn: ["a", "b"],
        estimateSeconds: 180,
      },
      { key: "a", title: "Validate domain", kind: "research", estimateSeconds: 30 },
      { key: "b", title: "Verify source", kind: "research", estimateSeconds: 60 },
    ];
    expect((await tool("sales_enqueue", { projectId: flow, tasks: chain })).added).toBe(3);
    const plan = await tool("sales_plan", { projectId: flow });
    expect(plan.critical).toBe(240);
    const request = { projectId: flow, count: 3, kind: "research", requestKey: "pull-1" };
    const one = await tool("sales_claim", request);
    expect(one.tasks).toHaveLength(2);
    expect((await tool("sales_claim", request)).replayed).toBe(true);
    const results = one.tasks.map((t) => ({
      taskId: t.id,
      revision: t.revision,
      state: "done",
      result: "test:proof",
    }));
    const report = await tool("sales_report", { projectId: flow, results });
    expect(report.unlocked).toBe(1);
    expect((await tool("sales_report", { projectId: flow, results })).replayed).toBe(2);
    const review = (await tool("sales_work", { projectId: flow, state: "ready" })).tasks[0];
    const task = await tool("sales_task", { projectId: flow, taskId: review.id });
    expect(task.prerequisites).toHaveLength(2);
    expect(task.prerequisites.every((t) => t.state === "done" && t.result === "test:proof")).toBe(true);
    const operational = await tool("sales_operations", { hours: 1, detail: true });
    expect(operational.fleet.done).toBeGreaterThanOrEqual(3);
    expect(operational.calls.succeeded).toBeGreaterThan(5);
    expect(operational.calls.measured).toBeGreaterThan(5);
    expect(operational.fleet.items.find((p) => p.id === flow).name).toBeUndefined();
    const logbook = await seller.get("/api/agent-access");
    expect(logbook.calls.find((c) => c.tool === "sales_report")).toMatchObject({
      outcome: "succeeded",
      surface: "mcp",
      traceId: expect.stringMatching(/^[a-f0-9]{32}$/),
    });
    log("operations", {
      finished: operational.fleet.done,
      executed: operational.calls.measured,
      linked: true,
    });
    const queued = await seller.get("/api/sales?view=plan&projectId=" + flow);
    expect(queued.total).toBe(180);
    log("project-graph", { steps: 3, critical: 240, afterReport: 180, replay: true, evidence: 2 });
    await handoff(w, app, seller, tool);
    const e = w.economy;
    expect((await e.fund(w.orgId)).ok).toBe(true);
    const query = {
      requestKey: "prospect:first",
      mode: "enrich",
      domain: "acme.test",
      fullName: "Alex Green",
      maxCostMicros: 2000,
    };
    const over = await seller.post("prospects", { ...query, maxCostMicros: 500 });
    expect(over.status).toBe(409);
    expect(e.catalog.calls).toHaveLength(0);
    const look = await seller.post("prospects", query);
    if (look.status !== 200)
      log("research-refused", { status: look.status, error: String(look.body.error).slice(0, 100) });
    expect(look.status).toBe(200);
    expect(look.body.people).toHaveLength(1);
    expect(look.body.people[0].email).toBe("alex@acme.test");
    expect(look.body.saved).toBe(false);
    expect(JSON.stringify(look.body)).not.toMatch(/hidden-upstream|Private Decoy|_treg/);
    expect(e.catalog.calls[0]).toMatchObject({
      id: "treg.people.enrich",
      ceilingMicros: 2000,
      meta: { org: w.orgId },
    });
    expect(look.body.reviewUntil).toBeTruthy();
    const replay = await seller.post("prospects", query);
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.receipt.id).toBe(look.body.receipt.id);
    expect(replay.body.people).toEqual(look.body.people);
    expect(e.catalog.calls).toHaveLength(1);
    const matches = await seller.get("/api/sales?view=matches&id=" + look.body.operationId);
    expect(matches.people).toEqual(look.body.people);
    const duplicate = await seller.post("accept", {
      id: look.body.operationId,
      position: 0,
      confirmed: true,
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toMatch(/already uses/);
    const billed = look.body.receipt.costMicros;
    const wallet = await e.read(w.orgId);
    expect(wallet.balanceMicros).toBe(200000 - billed);
    expect(wallet.heldMicros).toBe(0);
    log("wallet", { funded: 200000, charged: billed, released: true, matches: 1 });
    expect((await tool("sales_budget", {})).agentRemaining).toBe(0);
    const limits = await seller.post("limits", {
      revision: 0,
      dailyMicros: 3500,
      agentDailyMicros: 2000,
      maxCallMicros: 2000,
    });
    expect(limits.status).toBe(200);
    expect((await tool("sales_budget", {})).agentRemaining).toBe(2000);
    const mandate = "mnd_" + "a".repeat(26);
    const approvals = memoryApprovals({ now: Date.now });
    const waitpoints = memoryWaitpoints();
    let sequence = 0;
    // ADR 0040, decision 9. Until a mandate meters credits, it cannot
    // cover a billing tool. The current policy must still clear both floors.
    const covered = gateway(w, app, memoryPolicy(), {
      approvals,
      waitpoints,
      newHandle: () => "apr_" + String(++sequence).padStart(26, "0"),
    });
    const prospect = (requestKey, allowed, name = "scalar_sales_prospects", input = query) =>
      covered(token, "tools/call", {
        name: "admetos_call",
        arguments: {
          name,
          arguments: requestKey ? { ...input, requestKey } : input,
          ...(allowed ? { mandate } : {}),
        },
      });
    const pending = await prospect("prospect:agent", false);
    expect(pending.result.structuredContent?.status).toBe("pending_approval");
    expect(e.catalog.calls).toHaveLength(1);
    const follow = (id) => covered(token, "tools/call", { name: "admetos_approval", arguments: { id } });
    const approve = async (key, name, input) => {
      const hold = await prospect(key, true, name, input);
      const challenge = hold.result.structuredContent;
      expect(challenge.obligations).toContainEqual(
        expect.objectContaining({ reason: "floor.sensitive_human_approval" }),
      );
      const id = challenge.approval.id;
      expect((await follow(id)).result.structuredContent.status).toBe("pending");
      expect(challenge.obligations).toContainEqual(
        expect.objectContaining({ reason: "floor.irreversible_two_agents", count: 2 }),
      );
      approvals.vote(id, {
        principal: { kind: "person", id: "usr_revenue_reviewer", role: "member" },
        decision: "approve",
        at: new Date().toISOString(),
      });
      expect((await follow(id)).result.structuredContent.status).toBe("pending");
      const vote = approvals.vote(id, {
        principal: { kind: "person", id: "usr_account_admin1", role: "admin" },
        decision: "approve",
        at: new Date().toISOString(),
      });
      expect(vote).toBe("approved");
      return id;
    };
    const handle = await approve("prospect:agent");
    const authorized = await follow(handle);
    if (!authorized.result?.content || authorized.result.isError)
      log("paid-refusal", {
        status: authorized.status,
        error: (authorized.error?.message ?? authorized.result?.content?.[0]?.text)?.slice(0, 160),
      });
    expect(authorized.result.isError).not.toBe(true);
    expect(e.catalog.calls).toHaveLength(2);
    expect(e.catalog.calls[1].meta.agentId).toBe(agent.id);
    expect(e.catalog.calls[0].meta.agentId).toBeNull();
    const repeated = await follow(handle);
    expect((await follow(await approve("prospect:agent"))).result.isError).not.toBe(true);
    expect(repeated.result.isError).not.toBe(true);
    const beyond = await follow(await approve("prospect:beyond"));
    expect(beyond.result.isError).toBe(true);
    expect(e.catalog.calls).toHaveLength(2);
    const summary = (await seller.get("/api/sales?view=research")).research;
    expect(summary).toMatchObject({
      agentRemaining: 1200,
      spent: 1600,
      held: 0,
      remaining: 1900,
      agentSpent: 800,
    });
    expect((await e.read(w.orgId)).balanceMicros).toBe(200000 - 1600);
    expect((await seller.get("/api/sales?view=history")).items).toHaveLength(2);
    log("research-policy", {
      holds: 2,
      debited: 1600,
      callerAttributed: true,
      preventedOverdraft: true,
      replays: 2,
      preventedDuplicateContact: true,
    });
    // Run both new tools through the real workspace gateway. A zero
    // listed cost still has an approval, a recorded ceiling and a receipt.
    const accountQuery = {
      mode: "source",
      industry: "Robotics",
      country: "US",
      limit: 3,
      maxCostMicros: 1000,
    };
    const workQuery = { mode: "verify", email: "jordan@acme.test", maxCostMicros: 1000 };
    for (const [name, input, expected] of [
      ["scalar_sales_accounts", accountQuery, "Robotics"],
      ["scalar_sales_email", workQuery, "valid"],
    ]) {
      const exec = async () => follow(await approve("lab:" + name, name, input));
      const result = await exec();
      expect(result.result.isError).not.toBe(true);
      const serialized = JSON.stringify(result.result.content);
      expect(serialized).toContain(expected);
      expect(serialized).not.toMatch(/hidden-upstream|Private Decoy|wrong\.test|_treg/);
      const repeat = await exec();
      expect(repeat.result.isError).not.toBe(true);
      expect(JSON.stringify(repeat.result.content)).toContain(expected);
    }
    expect(e.catalog.calls).toHaveLength(4);
    expect(e.catalog.calls.slice(2).every((x) => x.meta.org === w.orgId && x.meta.agentId === agent.id)).toBe(
      true,
    );
    expect((await e.read(w.orgId)).balanceMicros).toBe(200000 - 2300);
    expect((await seller.get("/api/sales?view=research")).research).toMatchObject({
      agentRemaining: 500,
      spent: 2300,
      held: 0,
    });
    log("treg-approval", { newRoutes: 2, replays: 2, totalAgentSpend: 1500, totalSpend: 2300, rawFields: 0 });
    // Plan and lease without spending. Only a separately authorized call
    // can advance the prerequisite. Replaying the same lease costs nothing.
    const check = { mode: "people", domain: "acme.test", title: "Director", limit: 3, maxCostMicros: 500 };
    const verifiedPlan = {
      projectId: flow,
      tasks: [
        { key: "verify-directors", kind: "research", title: "Check directors", check },
        {
          key: "review-directors",
          kind: "review",
          title: "Review candidate evidence",
          dependsOn: ["verify-directors"],
        },
      ],
    };
    expect((await tool("sales_enqueue", verifiedPlan)).added).toBe(2);
    const lease = (
      await tool("sales_claim", {
        projectId: flow,
        kind: "research",
        checks: "only",
        count: 1,
        requestKey: "verified-pull",
      })
    ).tasks[0];
    expect(lease.check).toEqual(check);
    const run = { projectId: flow, taskId: lease.id, revision: lease.revision, check };
    const runOnce = async () => follow(await approve("paid:task", "scalar_sales_run_research", run));
    expect(e.catalog.calls).toHaveLength(4);
    const verified = await runOnce();
    expect(verified.result.isError).not.toBe(true);
    expect(JSON.stringify(verified.result.content)).toContain("named people");
    expect(JSON.stringify(verified.result.content)).not.toMatch(
      /alex@|jules@|_treg|Private Decoy|hidden-upstream/,
    );
    const retry = await runOnce();
    expect(retry.result.isError).not.toBe(true);
    expect(e.catalog.calls).toHaveLength(5);
    expect(e.catalog.calls.at(-1)).toMatchObject({
      ceilingMicros: 500,
      meta: { org: w.orgId, agentId: agent.id },
    });
    const proof = await tool("sales_task", { projectId: flow, taskId: lease.id });
    expect(proof.research).toEqual({ revision: lease.revision, state: "settled" });
    expect(proof.task.state).toBe("done");
    expect(proof.dependents[0].state).toBe("ready");
    expect((await e.read(w.orgId)).balanceMicros).toBe(200000 - 2300);
    log("verified-task", { approvals: 2, providerCalls: 1, unlocked: 1, rawFields: 0, ceilingMicros: 500 });
    const transfer=action=>seller.post(null,{action,credits:200,confirmed:true},"/api/billing/wallet");
    expect((await seller.get("/api/billing/wallet")).transfer.enabled).toBe(true);
    expect(await transfer("freeze")).toMatchObject({status:200});
    expect((await seller.get("/api/billing/wallet")).mode).toBe("frozen");
    expect(await transfer("cancel")).toMatchObject({status:200});
    expect(await transfer("freeze")).toMatchObject({status:200});
    expect(await transfer("transfer")).toMatchObject({status:200});
    expect(await transfer("transfer")).toMatchObject({status:200});
    expect((await e.read(w.orgId)).balanceMicros).toBe(2197700);
    expect(await tool("get_balance",{})).toMatchObject({wallet:"admetos",creditsRemaining:219,availableMicros:2197700,admetosCredits:2197});
    const paidHandle=await approve(null,"scalar_search_web",{query:"known"});
    expect(e.web).toEqual([]);
    const doneWeb=await follow(paidHandle);
    expect(doneWeb.result.isError).not.toBe(true);
    expect((await follow(paidHandle)).result.isError).not.toBe(true);
    expect(e.web).toEqual(["known"]);
    expect((await follow(await approve(null,"scalar_search_web",{query:"miss"}))).result.isError).not.toBe(true);
    expect(e.web).toEqual(["known","miss"]);
    const afterCharges=await tool("get_balance",{recent:5});
    expect(afterCharges).toMatchObject({wallet:"admetos",creditsRemaining:217,availableMicros:2177700,heldMicros:0});
    expect(afterCharges.receipts.items.map(r=>r.state)).toEqual(["released","paid"]);
    expect(afterCharges.receipts.items[1].ledgerId).toMatch(/^led_/);
    expect(JSON.stringify(afterCharges.receipts)).not.toMatch(/known|miss|example.test/);
    const quote=await seller.post(null,{action:"fund",credits:250},"/api/billing/wallet");
    expect(quote.status).toBe(200);
    expect((await e.read(w.orgId)).balanceMicros).toBe(2177700);
    log("shared-wallet",{imported:2000000,imports:1,replays:2,calls:2,charges:1,charged:20000,free:1,held:0,available:2177700});
    const address = { username: "tess", domain: "northwind.test" };
    const req = await tool("sales_request_mailbox", address);
    expect(req.state).toBe("requested");
    expect((await tool("sales_request_mailbox", address)).id).toBe(req.id);
    const filtered = await tool("sales_mailboxes", { q: "tess@", queue:"setup" });
    expect(filtered).toMatchObject([{ id: req.id, state: "requested" }]);
    expect(JSON.stringify(filtered)).not.toMatch(/approvedBy|credentials|providerKeyTag/);
    const saved = await app.call("/api/settings", {
      method: "PATCH",
      headers: { cookie: seller.session, "content-type": "application/json", origin: config.homepage },
      body: JSON.stringify({ agentMailApiKey: "fixture-mailbox" }),
    });
    expect(saved.status).toBe(200);
    expect((await seller.post("approve", { id: req.id })).body.state).toBe("approved");
    const setup = await approve(null, "scalar_sales_provision_mailbox", { id: req.id });
    const provision = await follow(setup);
    expect(provision.result.isError).not.toBe(true);
    expect(JSON.stringify(provision.result.content)).toContain("PAUSED");
    expect((await follow(setup)).result.isError).not.toBe(true);
    expect((await tool("sales_mailboxes", { q: "northwind.test" }))[0].inbox).toBe("PAUSED");
    expect(await tool("sales_mailboxes",{q:"northwind.test",queue:"setup"})).toEqual([]);
    expect(app.mail).toMatchObject({ orders: 0, inboxes: 1, sent: 0, rejected: 0 });
    log("mail-agent", { approvalVotes: 2, approvedAddress: true, provisions: 1, sends: 0 });
    const agenda={
      key:"pilot:daily:42",name:"Director coverage",domain:"acme.test",accounts:1,
      people:1,title:"Director",enrich:true,cadence:"daily",runs:3,maxCallMicros:1000,maxRunMicros:1700
    };
    const proposal=await tool("sales_propose_research_plan",agenda);
    expect(proposal).toMatchObject({replayed:false,status:"draft",lifetimeMicros:5100});
    expect(await tool("sales_propose_research_plan",agenda)).toMatchObject({replayed:true,id:proposal.id});
    const schedulePath="/api/sales?view=research_plans&id="+proposal.id;
    const agentTerms=(await tool("sales_research_plans",{id:proposal.id})).items[0];
    expect(agentTerms.specHash).toBeUndefined();
    expect(agentTerms.calls).toBe(0);
    const terms=(await seller.get(schedulePath)).items[0];
    const acceptance={id:proposal.id,revision:terms.revision,specHash:terms.specHash,confirmMicros:terms.lifetimeMicros};
    const approvedPlan=await seller.post("approve_research_plan",acceptance);
    expect(approvedPlan.status).toBe(200);
    expect(await tool("sales_pause_research_plan",{id:proposal.id,revision:approvedPlan.body.revision})).toMatchObject({status:"paused"});
    expect(e.catalog.calls).toHaveLength(5);
    log("treg-plan",{replay:true,grantedByAdmin:true,pausedByAgent:true,spent:0});
    // Pin the same typed value across the signed REST and gateway transports.
    // Browser rows come from Scalar's importer inside this disposable workspace.
    const adminView=(await app.call("/api/auth/admetos/status",{headers:{cookie:seller.session}})).headers.get("x-scalar-view");
    expect(adminView).toBeTruthy();
    const crmHeaders={cookie:seller.session,"content-type":"application/json",origin:config.homepage,"x-scalar-view":adminView};
    const {sdrJourney}=await import("./sdr.mjs");
    await sdrJourney({app,crmHeaders,tool,seller,log});
    expect(e.catalog.calls).toHaveLength(5);
    await reviewJourney({root,fixture,orgId:w.orgId,app,crmHeaders,tool,log});
    await outcomeJourney({root,fixture,orgId:w.orgId,app,crmHeaders,tool,log});
    const fieldBody={schemaVersion:1,requestKey:"crm:score",label:"Contract ceiling",key:"contract_ceiling",
      description:"Exact amount in USD",valueType:"NUMBER",recordKind:"contact",options:[]};
    const savedField=await app.call("/api/crm/fields",{method:"POST",headers:crmHeaders,body:JSON.stringify(fieldBody)});
    expect(savedField.status).toBe(200);
    expect(savedField.headers.get("cache-control")).toContain("no-store");
    const fieldRef={fieldId:(await savedField.json()).id,definitionRevision:1};
    const fieldColumn={kind:"custom",...fieldRef};
    const fieldItems=await tool("sales_fields",{kind:"contact"});
    expect(fieldItems.items).toMatchObject([{fieldId:fieldRef.fieldId,key:"contract_ceiling",revision:1}]);
    const initialPage=await tool("sales_records",{query:{kind:"contact",schemaVersion:2,search:"alex@acme.test"},columns:["email",fieldColumn]});
    expect(initialPage.rows).toHaveLength(1);
    expect(initialPage.rows[0].cells[0]).toBe("alex@acme.test");
    const target={id:initialPage.rows[0].id,kind:"contact"};
    const exact="9007199254740993.019";
    const edit={schemaVersion:1,requestKey:"crm:exact",changes:[{record:target,field:fieldRef,expectedValueRevision:0,
      operation:{kind:"SET",value:{type:"NUMBER",value:exact}}}]};
    const firstEdit=await tool("sales_set_fields",edit);
    expect(firstEdit).toMatchObject({updated:1,replay:false});
    expect(await tool("sales_set_fields",edit)).toMatchObject({updated:1,replay:true,batch:firstEdit.batch});
    const historyPage=await tool("sales_field_history",{record:target,fieldId:fieldRef.fieldId});
    expect(historyPage.items).toMatchObject([{value:exact,revision:1,source:"agent",actor:"You"}]);
    const privateDraft={name:"Ceilings",schemaVersion:2,visibility:"PRIVATE",requestKey:"crm:agent-view",
      definition:{schemaVersion:2,kind:"contact",filters:[{field:fieldColumn,op:"gt",value:"9007199254740993.018"}]},
      presentation:{schemaVersion:2,columns:["name",fieldColumn],density:"compact"}};
    const savedView=await tool("sales_save_view",privateDraft);
    const viewRef={id:savedView.id,revision:savedView.revision};
    expect((await tool("sales_views",{kind:"contact"})).items).toMatchObject([{...viewRef,mine:true}]);
    expect((await tool("sales_records",{view:viewRef})).rows[0].cells[1]).toEqual([exact,1,1]);
    const adminList=await app.call("/api/crm/views?kind=contact",{headers:crmHeaders});
    expect((await adminList.json()).items).toHaveLength(0);
    const humanRead=await app.call("/api/crm/query/v2",{method:"POST",headers:crmHeaders,
      body:JSON.stringify({query:privateDraft.definition,columns:privateDraft.presentation.columns})});
    expect((await humanRead.json()).rows).toMatchObject([{id:target.id,cells:[expect.any(String),[exact,1,1]]}]);
    if(supportsReads){
      const calls=[];
      const opts={
        workspace:{id:w.orgId,slug:"northwind"},initializeResult:init.result,tools:["sales_records"],
        review:({tool,inputSchema,arguments:args})=>tool==="sales_records"&&!!inputSchema.properties?.view&&args.view?.id===viewRef.id,
        callTool:async p=>{calls.push(p.name);return (await rpc(token,"tools/call",p)).result;}
      };
      expect(()=>scalarReads({...opts,workspace:{id:w.second,slug:"saltwater"}})).toThrow();
      const supervised=scalarReads(opts);
      await expect(supervised.read("sales_set_fields",edit)).rejects.toMatchObject({code:"scope"});
      const pair=await Promise.all([1,2].map(()=>supervised.read("sales_records",{view:viewRef})));
      for(const r of pair){
        expect(r.trusted).toBe(false);
        expect(r.value.rows[0].cells[1]).toEqual([exact,1,1]);
      }
      await expect(supervised.read("sales_records",{query:privateDraft.definition})).rejects.toMatchObject({code:"policy"});
      supervised.close();
      await expect(supervised.read("sales_records",{view:viewRef})).rejects.toMatchObject({code:"closed"});
      expect(calls).toEqual(["admetos_describe","admetos_call","admetos_call"]);
      log("conditional-reads",{descriptions:1,authorized:2,localRefusals:4});
    }
    const holding=await prospect("crm:delete",false,"scalar_sales_remove_view",viewRef);
    const wait=holding.result.structuredContent;
    expect(wait.status).toBe("pending_approval");
    expect(wait.obligations).toContainEqual(expect.objectContaining({reason:"floor.irreversible_two_agents",count:2}));
    const removal=wait.approval.id;
    for(const role of ["member","admin"]){
      expect((await follow(removal)).result.structuredContent.status).toBe("pending");
      approvals.vote(removal,{principal:{kind:"person",id:"usr_view_reviewer_"+role,role},
        decision:"approve",at:new Date().toISOString()});
    }
    expect((await follow(removal)).result.isError).not.toBe(true);
    expect((await tool("sales_views",{kind:"contact"})).items).toHaveLength(0);
    expect((await tool("sales_field_history",{record:target,fieldId:fieldRef.fieldId})).items).toHaveLength(1);
    await poggleJourney({w,tool,token,rpc,log,encoding,projectId});
    const sample=Array.from({length:54},(_,i)=>{
      const index=String(i+1).padStart(2,"0");
      const company=["Vela","Kestrel","Colton"][i%3];
      return {name:i===0?"Pilot Bell":"Pilot "+index,company,email:"pilot"+index+"@"+company.toLowerCase()+".test",
        title:["Head of sales","Planning lead","Revenue operations","Director"][i%4]};
    });
    expect(await tool("import_contacts",{rows:sample})).toMatchObject({created:sample.length,errors:[]});
    await workbookJourney({app,crmHeaders,tool,target,fieldRef,exact,log,projectId:flow});
    log("crm-records",{sample:sample.length,exact:true,actorPrivate:true,replay:true,deletedView:1,deletedRecords:0});
    const stopped = {
      projectId,
      tasks: [{ key: "revocable", kind: "qualify", title: "Hold this if permission changes" }],
    };
    await tool("sales_enqueue", stopped);
    const outstanding = (await tool("sales_claim", { projectId, count: 1 })).tasks[0];
    const revoked = await w.operator.post("/operator/agents", { agentId: agent.id, status: "revoked" });
    expect(revoked.status).toBe(303);
    await expect(issueGrant()).rejects.toMatchObject({code:"invalid_grant"});
    const publisher = httpBusPublisher({
      eventsUrl,
      token: async (org) => (await w.env.auth.api.platformBusToken({ body: { org } })).token,
      fetch: (i, init) => Promise.resolve(w.bus.request(String(i), init)),
    });
    expect(await w.env.auth.security.outbox.drain(publisher)).toBeGreaterThan(0);
    await w.deliverAll();
    const after = await seller.get("/api/sales?projectId=" + projectId);
    expect(after.counts.held).toBe(1);
    const held = after.tasks.find((t) => t.id === outstanding.id);
    expect(held.revision).toBe(outstanding.revision + 1);
    const late = await rpc(token, "tools/call", {
      name: "scalar_sales_finish",
      arguments: { ...finish, taskId: outstanding.id, revision: outstanding.revision },
    });
    expect(late.status).toBe(401);
    expect((await seller.get("/api/sales?projectId=" + projectId)).counts.done).toBe(1);
    log("revocation", { leased: 1, held: 1, lateCompletionRefused: true });
    // Join a second human through the actual Accounts invitation screen.
    // Delivery and both sessions are confined to the in-memory Accounts lab.
    const operatorMail = "seller-lab@example.com";
    const invitation = await w.owner.post("/orgs/northwind/invite", { email: operatorMail, role: "member" });
    expect(invitation.status).toBe(303);
    const invited = await person(w.env, operatorMail);
    const accept = new URL(lastLink(w.env, operatorMail, "invitation")).pathname;
    expect(location(await invited.browser.post(accept, {}))).toBe(ISSUER + "/orgs/northwind");
    const teammate = await signIn({ ...w, owner: invited.browser }, app, w.orgId, false, undefined, false);
    const memberMarker = (
      await app.call("/api/auth/admetos/status", { headers: { cookie: teammate.session } })
    ).headers.get("x-scalar-view");
    expect(memberMarker).toBeTruthy();
    const memberHeaders = {
      cookie: teammate.session,
      origin: config.homepage,
      "x-scalar-view": memberMarker,
      "content-type": "application/json",
    };
    const restricted = [
      ["POST", "/api/crm/fields", fieldBody],
      ["PATCH", "/api/crm/fields/"+fieldRef.fieldId, {}],
      ["DELETE", "/api/crm/fields/"+fieldRef.fieldId, {}],
      ["POST", "/api/crm/import/preview", {}],
      ["POST", "/api/crm/import/apply", {}],
      ["POST", "/api/crm/views", {...privateDraft,visibility:"WORKSPACE"}],
      ["POST", "/api/sales", { action:"approve_research_plan", data:{...acceptance,revision:2} }],
      ["POST", "/api/sales", { action:"close_research_plan", data:{id:proposal.id,revision:2} }],
      ["GET", "/api/settings/events"],
      ["GET", "/api/settings/service-checks"],
      ["PATCH", "/api/knowledge", {}],
      ["POST", "/api/ai-sdr", {}],
      ["PATCH", "/api/ai-sdr", {}],
      ["GET", "/api/sales?view=mailbox_history&id=" + req.id],
      ...[
        "quote",
        "buy",
        "approve",
        "provision",
        "dns",
        "withdraw_mailbox",
        "reconcile_mailbox",
        "registration",
      ].map((action) => ["POST", "/api/sales", { action, data: { id: req.id } }]),
      ["POST", "/api/sales", { action: "run_research", data: run }],
      [
        "POST",
        "/api/sales",
        { action: "apply_research", data: { ...run, heldRevision: lease.revision + 1 } },
      ],
      ["POST", "/api/sales", { action: "accounts", data: accountQuery }],
      ["POST", "/api/sales", { action: "addresses", data: workQuery }],
      [
        "POST",
        "/api/sales",
        { action: "save_company", data: { id: look.body.operationId, position: 0, confirmed: true } },
      ],
      ["GET", "/api/settings/voice"],
      ["PATCH", "/api/settings/voice", { enabled: true }],
      ["GET", "/api/texting/settings"],
      ["GET", "/api/webhook-endpoints"],
      ["POST", "/api/agent-access", { enabled: false }],
      ["POST", "/api/keys", { name: "unapproved" }],
      ["PATCH", "/api/keys/missing", { orbColor: "lagoon" }],
      ["DELETE", "/api/keys/missing", {}],
      ["PATCH", "/api/settings", { autoRadar: false }],
      ["POST", "/api/billing/wallet", {action:"transfer",credits:200,confirmed:true}],
      ["POST", "/api/billing/wallet", {action:"reconcile",id:req.id}],
      ["POST", "/api/billing/wallet", {action:"fund",credits:200}],
      ["POST", "/api/autopilot-plans/"+req.id+"/approve", {}],
      ["POST", "/api/billing/checkout", { plan: "pro" }],
      ["POST", "/api/outreach/mailboxes", {}],
      ["DELETE", "/api/outreach/mailboxes/missing", {}],
      ["POST", "/api/outreach/settings/autopilot", { on: true, confirm: "autopilot" }],
      ["POST", "/api/outreach/sending", { action: "resume" }],
      ["GET", "/api/mail-oauth/google/start"],
      ["GET", "/api/mail-oauth/microsoft/start"],
    ];
    for (const [method, path, body] of restricted) {
      const check = await app.call(path, {
        method,
        headers: memberHeaders,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      expect(check.status, method + " " + path).toBe(403);
    }
    const history = await teammate.get("/api/agent-access");
    expect(history.enabled).toBe(true);
    expect(history.calls.every((c) => !("traceId" in c))).toBe(true);
    expect((await teammate.get("/api/keys")).keys).toHaveLength(0);
    expect(
      (await teammate.post("", { action: "pause", reason: "operator stop" }, "/api/outreach/sending")).status,
    ).toBe(200);
    expect((await seller.get("/api/outreach/sending")).paused).toBe(true);
    expect((await seller.post("", { action: "resume" }, "/api/outreach/sending")).status).toBe(200);
    log("workspace-permissions", {
      invited: true,
      adminOnly: restricted.length,
      memberStop: true,
      adminResume: true,
    });

    async function runApproved(initial,initialSpend){
      expect(e.catalog.calls).toHaveLength(initial);
      const beforeTick=(await seller.get("/api/sales?view=research")).research;
      expect(beforeTick).toMatchObject({spent:initialSpend,held:0,agentSpent:1500});
      expect((await e.read(w.orgId)).balanceMicros).toBe(2180000-initialSpend);
      expect((await seller.post("limits",{
        revision:beforeTick.policy.revision,dailyMicros:15000,agentDailyMicros:10000,maxCallMicros:2000
      })).status).toBe(200);
      const tick=await app.jobs();
      expect(tick.schedules).toEqual([{state:"finished",reviews:1}]);
      expect((await app.jobs()).schedules).toEqual([]);
      const show=(await seller.get(schedulePath)).items[0];
      expect(show).toMatchObject({completed:1,spentMicros:1520,heldMicros:0,run:{people:1,companies:1,reviews:1,steps:3}});
      expect(show.run.receipts).toHaveLength(3);
      const limited=(await teammate.get(schedulePath)).items[0];
      expect(limited.run.receipts).toBeUndefined();
      expect(limited.specHash).toBeUndefined();
      expect(e.catalog.calls.slice(initial).map(c=>c.ceilingMicros)).toEqual([740,1,855]);
      expect((await e.read(w.orgId)).balanceMicros).toBe(2180000-initialSpend-1520);
      log("treg-scheduled",{calls:3,spent:1520,review:1,duplicateTicks:0,memberView:"counts"});
    }

    if (process.env.SCALAR_LAB_CHROMIUM) {
      const checkAdmin=await directConnector(app,seller.session,config.homepage,"workspace");
      const checkPersonal=await directConnector(app,seller.session,config.homepage,"personal");
      const checkMember=await directConnector(app,teammate.session,config.homepage,"workspace");
      const ui = spawn(process.execPath, [join(root, "scripts/admetos-lab/browser.mjs")], {
        env: {
          PATH: process.env.PATH,
          HOME: fixture,
          TMPDIR: fixture,
          SCALAR_LAB_CHROMIUM: process.env.SCALAR_LAB_CHROMIUM,
          SCALAR_LAB_PLAYWRIGHT: process.env.SCALAR_LAB_PLAYWRIGHT,
          SCALAR_LAB_SCREENS: process.env.SCALAR_LAB_SCREENS,
        },
        stdio: ["pipe", "inherit", "inherit","ipc"],
      });
      let ran=false,failed;
      ui.once("message",async event=>{
        try{
          expect(event).toBe("run-approved");
          await runApproved(12,6180);
          ran=true;
          ui.send("complete");
        }catch(error){
          failed=error;
          if(ui.connected)ui.send("failed");
        }
      });
      const end = once(ui, "exit");
      ui.stdin.end(
        JSON.stringify({
          origin: app.app,
          session: seller.session,
          member: teammate.session,
          card: launchPath.card,
        }),
      );
      const [code] = await end;
      if(failed)throw failed;
      expect(code).toBe(0);
      expect(ran).toBe(true);
      await checkMember();
      await checkPersonal();
      await checkAdmin(true);
      log("connections",{personal:1,admin:1,independent:1,memberView:0});
      expect(e.catalog.calls).toHaveLength(15);
      expect(new Set(e.catalog.calls.map((r) => r.id)).size).toBe(6);
      expect((await e.read(w.orgId)).balanceMicros).toBe(2180000 - 7700);
      expect((await seller.get("/api/sales?view=research")).research).toMatchObject({
        spent: 7700,
        held: 0,
        agentSpent: 3020,
      });
      expect(app.mail).toEqual({ orders: 1, checks: 1, inboxes: 2, sent: 0, rejected: 0 });
      const mailboxes = await seller.get("/api/sales?view=domains");
      expect(mailboxes.domains.map((r) => r.inbox)).toEqual(["PAUSED", "PAUSED"]);
      log("mail-browser", { ...app.mail, linkedPaused: 2 });
      log("treg-browser", { routes: 6, calls: 15, spent: 7700, account: true, deliveryCheck: true });
      log("browser", {
        skills: true,
        desktop: true,
        mobile: true,
        dark: true,
        lookup: true,
        saved: true,
        budget: true,
      });
    }else{
      expect((await seller.post("approve_research_plan",{...acceptance,revision:2})).status).toBe(200);
      await runApproved(5,2300);
    }
    const beforeSwitch = (await seller.get()).projects.map((p) => p.id).sort();
    expect(beforeSwitch).toHaveLength(process.env.SCALAR_LAB_CHROMIUM ? 4 : 3);
    expect(beforeSwitch).toEqual(expect.arrayContaining([projectId, flow]));
    const other = await signIn(w, app, w.second, true);
    expect((await other.get()).projects).toHaveLength(0);
    const empty = await other.post("prospects", query);
    expect(empty.status).toBe(402);
    expect(e.catalog.calls).toHaveLength(process.env.SCALAR_LAB_CHROMIUM ? 15 : 8);
    expect((await e.read(w.second)).heldMicros).toBe(0);
    // The full browser run can outlast the ordinary short-lived test
    // grant. Keep expiry and authorization as distinct assertions.
    const elapsed=Date.now()-expires;
    if(elapsed>30000)expect((await rpc(observer.access_token,"tools/list")).status).toBe(401);
    const renewed=await issueGrant(reader);
    expect((await rpc(renewed.access_token,"tools/list")).status).toBe(200);
    expect((await rpc(renewed.access_token,"tools/list",{},"saltwater")).status).toBe(403);
    log("grant-lifetime",{ttl:observer.expires_in,revokedReissueDenied:true,expiredChecked:elapsed>30000,freshAllowed:true,otherOrgRefused:true});
    const available = await other.get("/api/auth/admetos/workspaces");
    expect(available.items).toHaveLength(1);
    expect(available.items[0].role).toBe("Admin");
    const marker = (
      await app.call("/api/auth/admetos/status", { headers: { cookie: seller.session } })
    ).headers.get("x-scalar-view");
    expect(marker).toBeTruthy();
    const stale = await app.call("/api/sales", {
      method: "POST",
      headers: {
        cookie: other.session,
        "x-scalar-view": marker,
        origin: config.homepage,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: "create",
        data: { key: "wrong-workspace", name: "Incorrect workspace", slots: 1 },
      }),
    });
    expect(stale.status).toBe(403);
    const baseline = await other.get("/api/agent-access");
    for (const [method, path, body] of [
      ["POST","/api/numbers/outcomes",{campaignId:"no-access"}],
      ["POST","/api/numbers/options",{kind:"campaign"}],
      ["GET","/api/numbers"],
      ["GET", "/api/crm/fields?kind=contact"],
      ["POST", "/api/crm/query/v2", {query:{schemaVersion:2,kind:"contact"}}],
      ["POST", "/api/crm/field-values",edit],
      ["GET", "/api/keys"],
      ["GET", "/api/agent-access"],
      ["GET","/api/agent-access/connections?scope=personal"],
      ["POST","/api/agent-access/connections",{id:"fixture",scope:"workspace"}],
      ["POST", "/api/agent-access", { enabled: false }],
      ["POST", "/api/keys", { name: "wrong workspace" }],
      ["PATCH", "/api/settings", { autoRadar: false }],
    ]) {
      const result = await app.call(path, {
        method,
        headers: {
          cookie: other.session,
          "x-scalar-view": marker,
          origin: config.homepage,
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      expect(result.status, method + " " + path).toBe(403);
      expect((await result.json()).error).toContain("workspace changed");
    }
    expect((await other.get("/api/agent-access")).enabled).toBe(baseline.enabled);
    expect((await other.get("/api/keys")).keys).toHaveLength(0);
    expect(
      (await app.call("/api/keys", { headers: { cookie: teammate.session, "x-scalar-view": marker } }))
        .status,
    ).toBe(403);
    log("workspace-view", { sales: 1, crm: 3, settings: 7, actor: 1, sideEffects: 0 });
    expect((await other.get()).projects).toHaveLength(0);
    const back = await signIn(w, app, w.orgId, true, { session: other.session, id: available.items[0].id });
    expect((await back.get()).projects.map((p) => p.id).sort()).toEqual(beforeSwitch);
    expect((await back.get("/api/sales?projectId=" + projectId)).counts).toEqual({ done: 1, held: 1 });
    log("workspaces", { available: available.items.length, confirmedByIssuer: true, staleTabRejected: true });
    const ops = new Set(app.spans.map((s) => s.name));
    const byId = new Map(app.spans.map((s) => [s.traceId + "/" + s.spanId, s]));
    const linked = app.spans.filter((s) => s.parentSpanId && byId.has(s.traceId + "/" + s.parentSpanId));
    log("traces", {
      ...app.traceCheck,
      total: app.spans.length,
      operations: ops.size,
      linked: linked.length,
    });
    expect(app.traceCheck.rejected).toBe(0);
    expect(byId.size).toBe(app.spans.length);
    for (const op of [
      "scalar.session.login",
      "scalar.mcp.request",
      "scalar.mcp.sales_operations",
      "scalar.mcp.sales_fields",
      "scalar.mcp.sales_records",
      "scalar.mcp.sales_evaluate_workbook",
      "scalar.mcp.sales_capture_workbook",
      "scalar.mcp.sales_outbox",
      "scalar.mcp.sales_review_copy",
      "scalar.campaign.create",
      "scalar.campaign.review",
      ...(process.env.SCALAR_LAB_CHROMIUM ? ["scalar.campaign.edit"] : []),
      "scalar.mcp.sales_knowledge",
      "scalar.mcp.sales_check_claims",
      "scalar.mcp.sales_sdr",
      "scalar.mcp.sales_sdr_capacity",
      "scalar.mcp.sales_propose_sdr",
      "scalar.outreach.review",
      ...(process.env.SCALAR_LAB_CHROMIUM ? [
        "scalar.outreach.edit",
        "scalar.outreach.approve_batch",
        "scalar.outreach.decide",
      ] : []),
      "scalar.outreach.switch",
      "scalar.outreach.autopilot",
      "scalar.mcp.sales_campaign_outcomes",
      "scalar.mcp.sales_analytics",
      "scalar.sales.analytics",
      "scalar.sales.campaign_outcomes",
      "scalar.sales.report_options",
      "scalar.sales.activity",
      "scalar.mcp.sales_workbook_plan",
      "scalar.mcp.sales_queue_workbook",
      "scalar.crm.workbook_preview",
      "scalar.mcp.sales_field_history",
      "scalar.mcp.sales_set_fields",
      "scalar.mcp.sales_views",
      "scalar.mcp.sales_save_view",
      "scalar.mcp.sales_remove_view",
      "scalar.crm.create_field",
      "scalar.crm.query",
      "scalar.crm.views",
      "scalar.mcp.sales_guide",
      "scalar.mcp.sales_claim",
      "scalar.mcp.sales_mailboxes",
      "scalar.mcp.sales_research_plans",
      "scalar.mcp.sales_propose_research_plan",
      "scalar.mcp.sales_pause_research_plan",
      "scalar.sales.approve_research_plan",
      "scalar.research.schedule",
      "scalar.research.step",
      "scalar.mcp.sales_provision_mailbox",
      "scalar.integrations.mail",
      ...(process.env.SCALAR_LAB_CHROMIUM ? ["scalar.integrations.registrar"] : []),
      "scalar.integrations.accounts",
      "scalar.integrations.research",
      "scalar.integrations.billing",
      "scalar.wallet.reserve",
      "scalar.wallet.capture",
      "scalar.wallet.release",
      "scalar.wallet.transfer",
      "scalar.integrations.events",
      "scalar.events.publish",
      "scalar.sales.read",
    ]) {
      expect(ops.has(op), op).toBe(true);
    }
    expect(linked.some((s) => s.name === "scalar.mcp.sales_guide")).toBe(true);
    expect(linked.some((s) => s.name === "scalar.integrations.research")).toBe(true);
    log("journey", { replay: true, done: 1, switch: true, deniedOtherOrg: true, spans: app.spans.length });
  } catch (error) {
    console.error("Application", app.errors.slice(-6));
    throw error;
  } finally {
    await app.stop();
  }
});
