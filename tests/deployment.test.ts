import { describe, expect, test } from "vitest";
import { deploymentPlan, profileNames, INGEST } from "@/lib/deployment";
import { rateLimitBackend } from "@/lib/env-doctor";

type Env = Record<string, string | undefined>;
const site = "https://sales.example";
const key = (n: number) => Buffer.alloc(32, n).toString("base64");
const core = {
  POSTGRES_PRISMA_URL: "postgresql://tenant:private@db.example/app?sslmode=require",
  NEXT_PUBLIC_APP_URL: site,
  ADMETOS_ISSUER: "https://accounts.example",
  ADMETOS_CLIENT_ID: "client",
  ADMETOS_CLIENT_SECRET: "private",
};
const connected = {
  ...core,
  ADMETOS_EVENTS_URL: "https://events.example",
  ADMETOS_WEBHOOK_SECRET_KEY: key(1),
  INNGEST_SIGNING_KEY: "jobs",
  CRON_SECRET: "operator",
};
const platform = {
  ...connected,
  SCALAR_RESEARCH_CACHE_KEY: key(2),
  SCALAR_LIVE_POSTGRES_URL: core.POSTGRES_PRISMA_URL,
  SCALAR_REGISTRAR_WORKSPACE: "workspace",
  SCALAR_REGISTRAR_ACCOUNT: "account",
  SCALAR_REGISTRAR_TOKEN: "token",
  NEO4J_URI: "neo4j+s://unit.databases.neo4j.io",
  NEO4J_USERNAME: "owner",
  NEO4J_PASSWORD: "db",
  NEO4J_DATABASE: "neo4j",
  MAILBOX_SECRET_KEY: key(3),
  MCP_OAUTH_SECRET: "direct-secret",
  OAUTH_CONSENT_SECRET: "consent-secret",
  MAIL_OAUTH_STATE_SECRET: "mail-private-key-here",
  RESEARCH_URL: "https://research.example",
  ADMETOS_BILLING_URL: "https://billing.example",
  OPENAI_API_KEY: "internal",
  SCALAR_SHARED_WALLETS: "1",
  OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example",
};
const plan = (env: Env) => deploymentPlan(env, rateLimitBackend({ ...env, NODE_ENV: "production" }), site);

describe("workflow configuration", () => {
  test("requires no legacy auth, Stripe or unrelated vendors for ordinary Admetos usage", () => {
    const bare = plan(core);
    expect(bare.profiles.workspace.configured).toBe(true);
    expect(bare.profiles.gateway.missing).toEqual(["events", "jobs"]);
    expect(plan(connected).profiles.gateway.configured).toBe(true);
    expect(plan(connected).profiles.direct.missing).toEqual(["oauth"]);
    expect(plan(connected).profiles.research.missing).toEqual(["billing", "research"]);
    expect(plan(connected).profiles.delivery.missing).toEqual(["delivery"]);
    expect(plan(platform).issues).toEqual([]);
    for (const p of profileNames) expect(plan(platform).profiles[p].configured).toBe(true);
  });
  test("keeps direct OAuth, in-app AI and shared spending independently visible", () => {
    const result = plan({
      ...platform,
      SCALAR_SHARED_WALLETS: "0",
      OAUTH_CONSENT_SECRET: platform.MCP_OAUTH_SECRET,
      OPENAI_API_KEY: "",
    });
    expect(result.profiles.gateway.configured).toBe(true);
    expect(result.profiles.direct.configured).toBe(false);
    expect(result.profiles.assistant.configured).toBe(false);
    expect(result.profiles.research.missing).toEqual(["billing"]);
    expect(result.profiles.delivery.configured).toBe(true);
    expect(result.profiles.platform.missing).toEqual(["billing", "oauth", "assistant"]);
  });
  test("does not expose secret values when deployment settings are inconsistent", () => {
    const result = plan({
      ...platform,
      UPSTASH_REDIS_REST_TOKEN: "secret-value",
      NEXT_PUBLIC_APP_URL: "https://private.example",
      ADMETOS_ISSUER: "https://accounts.example/path",
      ADMETOS_EVENTS_WEBHOOK_URL: "https://private@issuer.example",
      POSTGRES_PRISMA_URL: "not a database",
      RESEARCH_URL: "http://untrusted.example",
      SCALAR_LOCAL_FIXTURE: "1",
    });
    expect(result.profiles.workspace.missing).toEqual([
      "database",
      "limits",
      "identity",
      "origin",
      "isolation",
    ]);
    expect(result.profiles.platform.missing).toEqual([
      ...result.profiles.workspace.missing,
      "events",
      "research",
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /private|secret-value|untrusted|issuer\.example|not a database/,
    );
  });
  test.each([
    "postgres://localhost/placeholder",
    "http://db.example",
    "postgresql://lock.example/test?sslmode=disable",
    "postgres://",
    "postgres://db.example/app?sslmode=require&ssl=false",
    "postgres://db.example/app?sslmode=require&sslmode=disable",
  ])("rejects an insecure or malformed hosted connection (%s)", (url) => {
    expect(plan({ ...platform, POSTGRES_PRISMA_URL: url }).profiles.workspace.missing).toContain("database");
  });
  test("recognizes a key reused in two encodings and requires independent recovery", () => {
    const hex = Buffer.alloc(32, 1).toString("hex");
    const result = plan({ ...platform, MAILBOX_SECRET_KEY: hex });
    expect(result.profiles.platform.missing).toEqual(["events", "delivery"]);
    expect(JSON.stringify(result)).not.toContain(hex);
    expect(plan({ ...platform, MAILBOX_SECRET_KEY: Buffer.alloc(32, 5).toString("hex") }).issues).toEqual([]);
    expect(plan({ ...platform, SCALAR_RESEARCH_CACHE_KEY: "bad" }).profiles.research.missing).toEqual([
      "research",
    ]);
  });
  test("treats the optional graph and registrar as separate rollouts and rejects poolers for LISTEN", () => {
    const result = plan({ ...platform, SCALAR_REGISTRAR_WORKSPACE: "", NEO4J_URI: "https://else.invalid" });
    expect(result.profiles.platform.configured).toBe(true);
    expect(result.profiles.graph.configured).toBe(false);
    expect(result.profiles.registrar.configured).toBe(false);
    for (const url of [
      core.POSTGRES_PRISMA_URL + "&pgbouncer=true",
      "postgresql://db.pooler.supabase.com:6543/app?sslmode=verify-full",
    ]) {
      const report = plan({ ...platform, SCALAR_LIVE_POSTGRES_URL: url });
      expect(report.profiles.live.missing).toEqual(["live"]);
      expect(report.profiles.workspace.configured).toBe(true);
    }
    expect(
      plan({ ...platform, ADMETOS_EVENTS_URL: "https://bus.example/v1" }).profiles.gateway.missing,
    ).toEqual(["events"]);
    expect(
      plan({ ...platform, RESEARCH_URL: "https://research.example/v1" }).profiles.research.missing,
    ).toEqual(["research"]);
  });
  test("matches the receiver's exact OIDC constraints and catches malformed OTLP headers", () => {
    const env = { ...platform, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: INGEST };
    expect(plan(env).profiles.monitoring.configured).toBe(false);
    const vercel = { ...env, VERCEL: "1", VERCEL_ENV: "production" };
    expect(plan(vercel).profiles.monitoring.configured).toBe(true);
    for (const value of [
      { VERCEL_ENV: "preview" },
      { OTEL_EXPORTER_OTLP_HEADERS: "auth=value" },
      { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: INGEST + "/extra" },
    ])
      expect(plan({ ...vercel, ...value }).profiles.monitoring.missing).toEqual(["traces"]);
    expect(plan({ ...platform, OTEL_EXPORTER_OTLP_HEADERS: "bad" }).profiles.monitoring.configured).toBe(
      false,
    );
    expect(
      plan({ ...platform, OTEL_EXPORTER_OTLP_HEADERS: "auth=basic%20data" }).profiles.monitoring.configured,
    ).toBe(true);
  });
  test("counts disabled or invalid sampling separately from a working signed-in workspace", () => {
    for (const rate of ["", "0", "-0.5", "1.2", "invalid"]) {
      const result = plan({ ...platform, OTEL_TRACES_SAMPLER_ARG: rate });
      expect(result.profiles.platform.missing).toEqual(["traces"]);
      expect(result.profiles.workspace.configured).toBe(true);
    }
    expect(plan({ ...platform, OTEL_TRACES_SAMPLER_ARG: "0.01" }).issues).toEqual([]);
  });
});

test("requires an explicit supported delivery width when parallel dispatch is requested",()=>{
  for (const raw of ["","1","2","4","8","16","32"," 4 "])
    expect(plan({...platform,SCALAR_DELIVERY_LANES:raw}).profiles.delivery.configured).toBe(true);
  for (const raw of ["0","-1","3","01","04","Infinity","4.0","33","64","auto"]){
    const result=plan({...platform,SCALAR_DELIVERY_LANES:raw});
    expect(result.profiles.delivery.missing).toEqual(["delivery"]);
    expect(result.profiles.platform.configured).toBe(false);
  }
});
