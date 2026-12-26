/**
 * Admetos research (ADR 0033) from Scalar, offline: the machine token at the
 * research audience, the calls Scalar's tools make, and the refusals an
 * operator reads. A fake issuer and a fake research service stand in for
 * Admetos.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { RESEARCH_AUDIENCE, RESEARCH_TOKEN_SCOPE, TokenCache, type BusDeps } from "@/lib/admetos/bus";
import { callResearch, researchConfig, type ResearchConfig } from "@/lib/admetos/research";
import { withActingAgent } from "@/lib/admetos/corrections";
import { opErrorMessage } from "@/lib/mcp/helpers";
import { OpError } from "@/lib/op-error";
import { BILLING_TOOLS, SCALAR_MCP_TOOLS } from "@/lib/admetos/mcp-tools";
import manifest from "../public/.well-known/admetos-app.json";
import {
  catalogCall,
  catalogDescribe,
  catalogSearch,
  getResearch,
  researchWeb,
  startResearch,
  type ResearchOps,
} from "@/lib/research-operations";

const ISSUER = "https://accounts.admetos.test";
const RESEARCH = "https://research.admetos.test";
const ORG = "org_acme12345";

const env = {
  RESEARCH_URL: `${RESEARCH}/`,
  ADMETOS_ISSUER: ISSUER,
  ADMETOS_CLIENT_ID: "scalar-web",
  ADMETOS_CLIENT_SECRET: "placeholder-client-secret",
};

type Seen = { url: string; method: string; headers: Record<string, string>; body: string };

function fakeAdmetos(answer: (req: Seen) => { status: number; json: unknown } = () => ({ status: 200, json: { result: { results: [] }, receipt: { id: "rsr_aaaaaaaaaaaaaaaa" } } })) {
  const seen: Seen[] = [];
  let minted = 0;
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const req: Seen = { url, method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === "string" ? init.body : "" };
    seen.push(req);
    if (url === `${ISSUER}/oauth2/token`) {
      minted++;
      return Response.json({ access_token: `tok_${minted}`, expires_in: 300 });
    }
    const a = answer(req);
    return Response.json(a.json, { status: a.status });
  }) as typeof globalThis.fetch;
  const deps: BusDeps = { fetch: fakeFetch, now: () => 1_000_000, cache: new TokenCache() };
  return { seen, deps, minted: () => minted };
}

const cfg = researchConfig(env) as ResearchConfig;
const opsWith = (deps: BusDeps, org: string | null = ORG): ResearchOps => ({ cfg, orgFor: async () => org, deps });

describe("research config", () => {
  it("is off unless the research URL and Scalar's Admetos client are all set", () => {
    expect(cfg.url).toBe(RESEARCH);
    expect(researchConfig({ ...env, RESEARCH_URL: undefined })).toBeNull();
    expect(researchConfig({ ...env, ADMETOS_CLIENT_SECRET: "" })).toBeNull();
    expect(researchConfig({ ...env, RESEARCH_URL: "http://research.example.com" })).toBeNull();
  });
});

describe("the machine token", () => {
  it("asks for the research audience with the three research scopes, for the workspace's org, once", async () => {
    const a = fakeAdmetos();
    await callResearch(cfg, ORG, { method: "POST", path: "/v1/search", body: { objective: "x", queries: ["x"] } }, a.deps);
    await callResearch(cfg, ORG, { method: "POST", path: "/v1/search", body: { objective: "y", queries: ["y"] } }, a.deps);
    const mint = a.seen.filter((s) => s.url.endsWith("/oauth2/token"));
    expect(mint).toHaveLength(1);
    const form = new URLSearchParams(mint[0].body);
    expect(form.get("resource")).toBe(RESEARCH_AUDIENCE);
    expect(form.get("scope")).toBe(RESEARCH_TOKEN_SCOPE);
    expect(form.get("org")).toBe(ORG);
    expect(form.get("grant_type")).toBe("client_credentials");
    const calls = a.seen.filter((s) => s.url.startsWith(RESEARCH));
    expect(calls.every((c) => c.headers.authorization === "Bearer tok_1")).toBe(true);
    // Every call carries a trace on to Admetos.
    expect(calls.every((c) => /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/.test(c.headers.traceparent ?? ""))).toBe(true);
  });

  it("is cached apart from the bus's tokens for the same org", async () => {
    const a = fakeAdmetos();
    a.deps.cache.set(`${ISSUER}|scalar-web|${ORG}|urn:admetos:events|events:publish`, "bus_token", 10_000_000);
    await callResearch(cfg, ORG, { method: "GET", path: "/v1/catalog/search?q=seo" }, a.deps);
    expect(a.minted()).toBe(1);
  });

  it("is minted again once after a 401, and not a third time", async () => {
    let calls = 0;
    const a = fakeAdmetos(() => (++calls === 1 ? { status: 401, json: { error: "unauthorized" } } : { status: 200, json: { ok: true } }));
    const out = await callResearch(cfg, ORG, { method: "GET", path: "/v1/tasks/rtk_aaaaaaaaaaaaaaaa" }, a.deps);
    expect(out.ok).toBe(true);
    expect(a.minted()).toBe(2);

    const b = fakeAdmetos(() => ({ status: 401, json: { error: "unauthorized" } }));
    const refused = await callResearch(cfg, ORG, { method: "GET", path: "/v1/tasks/rtk_aaaaaaaaaaaaaaaa" }, b.deps);
    expect(refused.ok).toBe(false);
    expect(b.minted()).toBe(2);
  });

  it("says Scalar is not installed when Admetos refuses the token", async () => {
    const deps: BusDeps = {
      fetch: (async () => Response.json({ error: "invalid_grant" }, { status: 400 })) as unknown as typeof fetch,
      now: () => 0,
      cache: new TokenCache(),
    };
    const out = await callResearch(cfg, ORG, { method: "GET", path: "/v1/catalog/search?q=seo" }, deps);
    expect(out).toMatchObject({ ok: false, status: 403, code: "not_installed" });
  });
});

describe("the tools' calls", () => {
  const user = "user_1";
  const bodyOf = (a: ReturnType<typeof fakeAdmetos>) => JSON.parse(a.seen.filter((s) => s.url.startsWith(RESEARCH)).at(-1)!.body);
  const urlOf = (a: ReturnType<typeof fakeAdmetos>) => a.seen.filter((s) => s.url.startsWith(RESEARCH)).at(-1)!.url;

  it("search the web with an objective and queries", async () => {
    const a = fakeAdmetos();
    const out = await researchWeb(user, { objective: "Who leads Acme's platform team?", queries: ["acme platform lead"], mode: "fast" }, opsWith(a.deps));
    expect(urlOf(a)).toBe(`${RESEARCH}/v1/search`);
    expect(bodyOf(a)).toEqual({ objective: "Who leads Acme's platform team?", queries: ["acme platform lead"], mode: "fast" });
    expect(out).toMatchObject({ receipt: { id: "rsr_aaaaaaaaaaaaaaaa" } });
  });

  it("start a task on base by default, and read it back by id only", async () => {
    const a = fakeAdmetos();
    await startResearch(user, { question: "When was Acme founded?" }, opsWith(a.deps));
    expect(bodyOf(a)).toEqual({ input: "When was Acme founded?", processor: "base" });
    await getResearch(user, "rtk_abcdefghijklmnop", opsWith(a.deps));
    expect(urlOf(a)).toBe(`${RESEARCH}/v1/tasks/rtk_abcdefghijklmnop`);
    await expect(getResearch(user, "../catalog/call", opsWith(a.deps))).rejects.toMatchObject({ status: 400 });
  });

  it("search, describe and call the catalog, refusing an id that is not one", async () => {
    const a = fakeAdmetos();
    await catalogSearch(user, "backlinks for a domain", 5, opsWith(a.deps));
    expect(urlOf(a)).toBe(`${RESEARCH}/v1/catalog/search?q=backlinks+for+a+domain&limit=5`);
    await catalogDescribe(user, "seo.backlinks", opsWith(a.deps));
    expect(urlOf(a)).toBe(`${RESEARCH}/v1/catalog/tools/seo.backlinks`);
    await expect(catalogDescribe(user, "seo/../../admin", opsWith(a.deps))).rejects.toMatchObject({ status: 400 });
    await catalogCall(user, { tool: "seo.backlinks", arguments: { domain: "acme.example" } }, opsWith(a.deps));
    expect(bodyOf(a)).toEqual({ tool: "seo.backlinks", arguments: { domain: "acme.example" } });
  });

  it("never let a catalog call ask for a ceiling above Scalar's", async () => {
    const a = fakeAdmetos();
    await catalogCall(user, { tool: "seo.backlinks", maxCostMicros: 10_000_000 }, opsWith(a.deps));
    expect(bodyOf(a).maxCostMicros).toBe(250_000);
  });

  it("refuse plainly when the workspace is not linked to Admetos, or research is off", async () => {
    const a = fakeAdmetos();
    await expect(researchWeb(user, { objective: "x", queries: ["x"] }, opsWith(a.deps, null))).rejects.toMatchObject({ status: 409 });
    await expect(researchWeb(user, { objective: "x", queries: ["x"] }, { ...opsWith(a.deps), cfg: null })).rejects.toMatchObject({ status: 501 });
    expect(a.seen).toHaveLength(0);
  });

  it("names only the authenticated actor on the hold, even with simultaneous calls", async () => {
    const a = fakeAdmetos();
    const ops = opsWith(a.deps);
    const fake = { objective: "Research", queries: ["first"], agentId: "agt_invalid_1234" };
    await Promise.all([
      withActingAgent("admetos:agt_verified_1234", () => catalogCall(user, { tool: "treg.people.search" }, ops)),
      withActingAgent("admetos:agt_verified_5678", () => startResearch(user, { question: "x" }, ops)),
      researchWeb(user, fake, ops),
    ]);
    const body = (part: string) => JSON.parse(a.seen.find((r) => r.url.endsWith(part))!.body);
    expect(body("/v1/catalog/call").agentId).toBe("agt_verified_1234");
    expect(body("/v1/tasks").agentId).toBe("agt_verified_5678");
    expect(body("/v1/search")).not.toHaveProperty("agentId");
  });

  it("does not direct an agent to buy Scalar credits for a different wallet", async () => {
    const a = fakeAdmetos(() => ({ status: 402, json: { error: "insufficient_funds" } }));
    const error = await catalogCall(user, { tool: "treg.people.search" }, opsWith(a.deps)).catch((e) => e);
    expect(error).toBeInstanceOf(OpError);
    const answer = JSON.parse(opErrorMessage(error as OpError));
    expect(answer).toMatchObject({ wallet: "admetos", code: 402, retryAfterPurchase: false });
    expect(answer).not.toHaveProperty("remedy");
  });

  it("turn an empty wallet into a sentence the operator can act on", async () => {
    const a = fakeAdmetos(() => ({ status: 402, json: { error: "insufficient_funds" } }));
    await expect(researchWeb(user, { objective: "x", queries: ["x"] }, opsWith(a.deps))).rejects.toMatchObject({
      status: 402,
      message: expect.stringContaining("Admetos wallet"),
    });
  });
});

describe("spending the Admetos wallet", () => {
  // research_web, research_start and catalog_call are paid from the org's
  // wallet. Declared as billing, the Admetos gateway asks a person before an
  // agent spends, and the MCP route lets only a workspace admin call them
  // with an Admetos token, as it does for buying credits.
  const declared = (name: string) => SCALAR_MCP_TOOLS.find((t) => t.name === name);
  const manifestTool = (name: string) =>
    (manifest as { mcp: { tools: { name: string; areas?: string[] }[] } }).mcp.tools.find((t) => t.name === name);

  it("is declared as billing for every paid research tool, in code and in the manifest", () => {
    for (const name of ["research_web", "research_start", "catalog_call"]) {
      expect(BILLING_TOOLS.has(name)).toBe(true);
      expect(declared(name)?.areas).toEqual(["billing"]);
      expect(manifestTool(name)?.areas).toEqual(["billing"]);
    }
  });

  it("is not claimed by the free reads", () => {
    for (const name of ["research_get", "catalog_search", "catalog_describe"]) {
      expect(BILLING_TOOLS.has(name)).toBe(false);
      expect(manifestTool(name)?.areas).toBeUndefined();
    }
  });
});
