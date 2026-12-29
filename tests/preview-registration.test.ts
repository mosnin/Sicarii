import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { GET } from "@/app/api/auth/admetos/manifest/route";
import { admetosConfig } from "@/lib/admetos/config";
import { busConfig } from "@/lib/admetos/bus";
import { researchConfig } from "@/lib/admetos/research";
import { webhookEndpoint } from "@/lib/admetos/subscriptions";
import { configuration as walletConfig } from "@/lib/wallet/client";
import { deploymentPlan, SALES_PREVIEW } from "@/lib/deployment";
import published from "../public/.well-known/admetos-app.json";

const accounts = "https://accounts.stage.example";
const env = {
  NEXT_PUBLIC_APP_URL: SALES_PREVIEW,
  SCALAR_PREVIEW_ISSUER: accounts,
  ADMETOS_ISSUER: accounts,
  ADMETOS_CLIENT_ID: "stage-client",
  ADMETOS_CLIENT_SECRET: "never-share",
  ADMETOS_EVENTS_URL: "https://events.stage.example",
  RESEARCH_URL: "https://research.stage.example",
  ADMETOS_BILLING_URL: "https://billing.stage.example",
  POSTGRES_PRISMA_URL: "postgres://db.example/test?sslmode=verify-full",
};

afterEach(() => vi.unstubAllEnvs());

describe("the two independent Scalar installations", () => {
  test("publishes the byte-exact reviewed contract on the ordinary site", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", published.homepage);
    vi.stubEnv("SCALAR_PREVIEW_ISSUER", undefined);
    vi.stubEnv("VERCEL_PROJECT_ID", "production");
    expect(await GET().text()).toBe(readFileSync("public/.well-known/admetos-app.json", "utf8"));
  });

  test("uses a single preview origin for every callback, record and subscription", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", SALES_PREVIEW + "/");
    vi.stubEnv("VERCEL_PROJECT_ID", undefined);
    vi.stubEnv("VERCEL_URL", "ephemeral.example");
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const raw = await res.text();
    expect(raw).not.toContain("tryscalar.xyz");
    expect(raw).not.toContain("ephemeral.example");
    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(64 * 1024);
    const preview: typeof published = JSON.parse(raw);
    expect(preview.homepage).toBe(SALES_PREVIEW);
    expect(preview.name).toBe("Scalar Preview");
    expect(preview.auth.redirectUris).toEqual([admetosConfig(env)?.redirectUri]);
    expect(preview.auth.postLogoutRedirectUris).toEqual([admetosConfig(env)?.postLogoutRedirectUri]);
    expect(preview.mcp.url).toBe(SALES_PREVIEW + "/api/mcp/mcp");
    for (const row of preview.events.subscribes) expect(row.endpoint).toBe(webhookEndpoint(env));
    expect(preview.objects.some((row) => row.url.endsWith("/{id}#conversations"))).toBe(true);
    expect(JSON.parse(raw.replaceAll(SALES_PREVIEW, published.homepage))).toEqual({
      ...published,
      name: preview.name,
      description: preview.description,
    });
  });

  test("never publishes production callbacks for an unreviewed site setting", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://sandbox.example");
    expect(GET().status).toBe(503);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", SALES_PREVIEW);
    vi.stubEnv("VERCEL_PROJECT_ID", "another-project");
    expect(GET().status).toBe(503);
  });

  test("fails closed if the staging project is pointed at another site", async () => {
    vi.stubEnv("VERCEL_PROJECT_ID", "prj_xgARl0TRqm1ameN9kc7LwmpEwPst");
    for (const site of [undefined, published.homepage, SALES_PREVIEW + "/path", "https://example.com"]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", site);
      expect(GET().status).toBe(503);
      expect(await GET().text()).not.toContain("https:");
    }
  });

  test("requires a separate issuer before enabling people and machine tokens", () => {
    const plan = (v: Record<string, string | undefined>) => deploymentPlan(v, "postgres", published.homepage);
    expect(plan(env).profiles.workspace.configured).toBe(true);
    for (const select of [admetosConfig, busConfig, researchConfig, walletConfig]) {
      expect(select(env)).not.toBeNull();
      for (const issuer of [
        undefined,
        "",
        "https://admetos.si",
        "https://accounts.admetos.org/",
        "https://accounts.admetos.org.",
        "https://admetos-accounts.mosninco.workers.dev",
        "http://auth.example",
        "https://wrong.example/callback",
        SALES_PREVIEW,
        "https://127.0.0.1",
      ]) {
        const target = { ...env, SCALAR_PREVIEW_ISSUER: issuer, ADMETOS_ISSUER: issuer };
        expect(select(target)).toBeNull();
        expect(plan(target).profiles.workspace.missing).toContain("identity");
      }
      expect(select({ ...env, ADMETOS_ISSUER: "https://other.example" })).toBeNull();
      expect(select({ ...env, SCALAR_PREVIEW_ISSUER: undefined })).toBeNull();
      expect(select({ ...env, NEXT_PUBLIC_APP_URL: published.homepage })).toBeNull();
    }
    expect(plan({ ...env, SCALAR_PREVIEW_ISSUER: undefined }).profiles.workspace.missing).toEqual([
      "identity",
    ]);
  });

  test("refuses mixed installations even with a valid preview issuer", () => {
    const mixed = {
      ...env,
      ADMETOS_EVENTS_URL: "https://events.admetos.org",
      RESEARCH_URL: "https://research.admetos.si",
      ADMETOS_BILLING_URL: "https://billing.admetos.org",
    };
    expect(busConfig(mixed)).toBeNull();
    expect(researchConfig(mixed)).toBeNull();
    expect(walletConfig(mixed)).toBeNull();
    const hook = published.events.subscribes[0].endpoint;
    expect(busConfig({ ...env, ADMETOS_EVENTS_WEBHOOK_URL: hook })).toBeNull();
    expect(busConfig({ ...env, ADMETOS_EVENTS_WEBHOOK_URL: webhookEndpoint(env) })).not.toBeNull();
    const warnings = deploymentPlan(mixed, "postgres", published.homepage).issues;
    expect(JSON.stringify(warnings)).not.toContain("never-share");
    for (const name of ["ADMETOS_EVENTS_URL", "ADMETOS_BILLING_URL", "RESEARCH_URL"])
      expect(warnings.flatMap((i) => i.variables)).toContain(name);
  });
});
