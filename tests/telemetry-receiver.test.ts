import { beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { receive, type Config } from "../workers/telemetry";
import { parse } from "../workers/telemetry/parse";
import {
  AUDIENCE,
  APP,
  INGEST,
  MAIL_KEYS,
  MAIL_RUNS,
  packet,
  type Span,
  TRACE_BATCH,
} from "@/lib/admetos/span-wire";

const sink = vi.fn();
const env: Config = {
  STAGE: "preview",
  VERCEL_PROJECT_ID: "prj_111111",
  VERCEL_TEAM_ID: "team_222222",
  VERCEL_PROJECT_NAME: "test-only",
  VERCEL_TEAM_SLUG: "test-owner",
  TRACES: { writeDataPoint: sink },
};
const identity = {
  sub: "owner:test-owner:project:test-only:environment:production",
  aud: AUDIENCE,
  iss: "https://oidc.vercel.com/test-owner",
  owner_id: env.VERCEL_TEAM_ID,
  project_id: env.VERCEL_PROJECT_ID,
  environment: "production",
  deployment_id: "dpl_333333",
};
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let token: string;
async function issue(patch: Record<string, unknown> = {}) {
  return new SignJWT({ ...identity, exp: Math.floor(Date.now() / 1000) + 90, ...patch })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuedAt()
    .sign(pair.privateKey);
}
beforeAll(async () => {
  pair = await generateKeyPair("RS256");
  token = await issue();
});
function keys(issuer: string): JWTVerifyGetKey {
  expect(issuer).toBe(identity.iss);
  return async () => pair.publicKey;
}
function span(n = 1): Span {
  const now = Date.now();
  return {
    traceId: "a".repeat(32),
    spanId: n.toString(16).padStart(16, "0"),
    name: "scalar.mcp.sales_claim",
    kind: 2,
    startTimeUnixNano: String(now - 45) + "000000",
    endTimeUnixNano: String(now) + "000000",
    attributes: [APP],
    status: { code: 1 },
  };
}
function send(data: unknown, jwt = token, overrides: Partial<Config> = {}) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  return receive(
    new Request(INGEST, {
      method: "POST",
      body,
      headers: { "content-type": "application/json", authorization: "Bearer " + jwt },
    }),
    { ...env, ...overrides },
    keys,
  );
}
describe("Scalar analytics receiver", () => {
  it("serves public service history only to its own deployment and always from its assigned stage", async () => {
    const data = vi.fn(async () => ({ success: true, results: [] }));
    const bind = vi.fn(() => ({ all: data }));
    const store = { prepare: vi.fn(() => ({ bind })) } as unknown as NonNullable<Config["SERVICE_SAMPLES"]>;
    const worker = { ...env, SERVICE_SAMPLES: store };
    const read = (jwt?: string, search = "", method = "GET") =>
      receive(
        new Request(AUDIENCE + "/v1/availability" + search, {
          method,
          headers: jwt ? { authorization: "Bearer " + jwt } : {},
        }),
        worker,
        keys,
      );
    expect((await read()).status).toBe(401);
    expect((await read(await issue({ project_id: "prj_other123" }))).status).toBe(401);
    expect((await read(token, "?stage=live")).status).toBe(404);
    expect((await read(token, "", "POST")).status).toBe(405);
    expect(data).not.toHaveBeenCalled();
    const res = await read(token);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      stage: "preview",
      schema: "scalar.availability.v1",
      samples: [],
    });
    expect(bind).toHaveBeenCalledWith("preview", expect.any(Number), expect.any(Number), 192);
    data.mockRejectedValueOnce(new Error("Private failure"));
    const denied = await read(token);
    expect(denied.status).toBe(503);
    expect(await denied.text()).toBe("");
  });

  it("accepts only this deployment identity and audience", async () => {
    sink.mockClear();
    for (const patch of [
      { project_id: "prj_444444" },
      { owner_id: "team_555555" },
      { environment: "preview" },
      { aud: "https://example.invalid" },
      { iss: "https://oidc.vercel.com" },
      { sub: "owner:test-owner:project:other-app:environment:production" },
      { exp: 10 },
      { deployment_id: "" },
    ]) {
      const r = await send(packet([span()]), await issue(patch));
      expect(r.status).toBe(401);
      expect(await r.text()).toBe("");
    }
    expect(sink).not.toHaveBeenCalled();
    expect((await send({}, token, { VERCEL_TEAM_ID: "" })).status).toBe(503);
    expect((await receive(new Request(INGEST, { method: "POST" }), env, keys)).status).toBe(401);
    expect((await receive(new Request(INGEST), env, keys)).status).toBe(405);
    expect((await receive(new Request(AUDIENCE + "/health"), env, keys)).status).toBe(204);
  });
  it("measures sender setup, work email and company research without recipient, account, receipt or search data", async () => {
    sink.mockClear();
    const names = [
      "scalar.sales.mailbox_history",
      "scalar.sales.registration",
      "scalar.sales.dns",
      "scalar.sales.withdraw_mailbox",
      "scalar.sales.reconcile_mailbox",
      "scalar.integrations.mail",
      "scalar.integrations.registrar",
      "scalar.agent.sales_mailboxes",
      "scalar.agent.sales_request_mailbox",
      "scalar.agent.sales_provision_mailbox",
      "scalar.sales.accounts",
      "scalar.sales.addresses",
      "scalar.sales.save_company",
      "scalar.sales.run_research",
      "scalar.sales.apply_research",
      "scalar.agent.sales_run_research",
      "scalar.mcp.sales_run_research",
      "scalar.research.schedule",
      "scalar.research.step",
      "scalar.agent.sales_research_plans",
      "scalar.agent.sales_propose_research_plan",
      "scalar.agent.sales_pause_research_plan",
      "scalar.mcp.sales_research_plans",
      "scalar.mcp.sales_propose_research_plan",
      "scalar.mcp.sales_pause_research_plan",
      "scalar.sales.research_plans",
      "scalar.sales.approve_research_plan",
      "scalar.sales.pause_research_plan",
      "scalar.sales.close_research_plan",
      "scalar.sales.propose_research_plan",
      "scalar.mcp.sales_email",
      "scalar.mcp.sales_accounts",
      "scalar.agent.sales_email",
      "scalar.agent.sales_accounts",
    ];
    const batch = names.map((name, i) => ({ ...span(i + 1), name }));
    expect((await send(packet(batch))).status).toBe(200);
    expect(sink.mock.calls.map(([point]) => point.blobs[1])).toEqual(names);
    for (const field of ["domain", "email", "receipt", "query", "fullName"]) {
      const item = { ...batch[0], attributes: [APP, { key: field, value: { stringValue: "private" } }] };
      expect((await send(packet([item as Span]))).status).toBe(400);
    }
    expect(sink).toHaveBeenCalledTimes(names.length);
    expect(JSON.stringify(sink.mock.calls)).not.toContain("private");
  });
  it("allows campaign operations without recipient, proof, reviewer or message data",async()=>{
    sink.mockClear();
    const names=[
      "scalar.campaign.review","scalar.campaign.read","scalar.campaign.create",
      "scalar.campaign.edit","scalar.campaign.archive","scalar.campaign.write",
      "scalar.campaign.remove","scalar.campaign.retry","scalar.campaign.enroll",
      "scalar.mcp.sales_review_copy","scalar.agent.sales_review_copy","scalar.agent.sales_analytics"
    ];
    const batch=names.map((name,i)=>({...span(i+1),name}));
    expect((await send(packet(batch))).status).toBe(200);
    expect(sink.mock.calls.map(([point])=>point.blobs[1])).toEqual(names);
    for (const key of ["subject","body","contact","recipient","reviewer","sourceIds","campaignId","proof","url"]){
      const record={...batch[0],attributes:[APP,{key,value:{stringValue:"private"}}]};
      expect((await send(packet([record as Span]))).status).toBe(400);
    }
    expect(sink).toHaveBeenCalledTimes(names.length);
    expect(JSON.stringify(sink.mock.calls)).not.toContain("private");
  });
  it("rejects a nonconforming batch before the first write", async () => {
    sink.mockClear();
    const first = span();
    const second = span(2);
    for (const extra of [
      { name: "scalar.mcp.anything_new" },
      { name: "scalar.sales.person@example.invalid" },
      { attributes: [APP, { key: "admetos.org", value: { stringValue: "person@example.invalid" } }] },
      { attributes: [APP, APP] },
      { attributes: [] },
      { status: { code: 2, message: "sensitive" } },
      { events: [{ name: "mail body" }] },
      { input: "message body" },
      { credential: "must stay private" },
      { traceId: "0".repeat(32) },
      { spanId: first.spanId },
      { parentSpanId: second.spanId },
      { startTimeUnixNano: "9999999999999999999" },
      { endTimeUnixNano: "1000000000000000000" },
    ]) {
      const batch = packet([first, { ...second, ...extra } as Span]);
      expect((await send(batch)).status).toBe(400);
    }
    expect((await send("z".repeat(200000))).status).toBe(413);
    expect((await send("not-json")).status).toBe(400);
    expect((await send(packet([]))).status).toBe(400);
    expect(sink).not.toHaveBeenCalled();
  });
  it("accepts only coherent worker totals and rejects an entire mixed batch", async () => {
    const counts = (values: number[]) =>
      values.map((n, i) => ({ key: MAIL_KEYS[i], value: { intValue: String(n) } }));
    const counters = counts([100, 60, 10, 0, 1]);
    const good: Span = { ...span(2), name: "scalar.outreach.drain", kind: 1, attributes: [APP, ...counters] };
    sink.mockClear();
    for (const change of [
      { name: "scalar.mcp.sales_claim" },
      { kind: 2 },
      { attributes: [APP, ...counters, counters[0]] },
      { attributes: [APP, ...counters.slice(0, 4)] },
      ...[
        [2, 2, 1, 0, 0],
        [4, 0, 0, 0, 2],
        [1, 0, 0, 3, 0],
        [3.3, 2, 0, 0, 1],
        [3, -2, 0, 0, 0],
        [1e7, 3, 0, 0, 0],
      ].map((ns) => ({ attributes: [APP, ...counts(ns)] })),
    ]) {
      expect((await send(packet([span(), { ...good, ...change } as Span]))).status).toBe(400);
    }
    expect(sink).not.toHaveBeenCalled();
    for (const name of MAIL_RUNS) {
      expect((await send(packet([{ ...good, name }]))).status).toBe(200);
      expect(sink.mock.calls.at(-1)?.[0].doubles.slice(4)).toEqual([100, 60, 10, 0, 1]);
    }
  });
  it("bounds writes per invocation, separates preview, and keeps trace lineage", async () => {
    sink.mockClear();
    const batch = Array.from({ length: TRACE_BATCH }, (_, i) => span(i + 1));
    const first = batch[0];
    first.parentSpanId = "b".repeat(16);
    first.status.code = 2;
    first.attributes.push(
      { key: "http.response.status_code", value: { intValue: "429" } },
      { key: "error.type", value: { stringValue: "throttled" } },
    );
    expect(parse(packet([...batch, span(TRACE_BATCH + 1)]), "live")).toBeNull();
    expect((await send(packet(batch))).status).toBe(200);
    expect(sink).toHaveBeenCalledTimes(TRACE_BATCH);
    expect(sink.mock.calls[0][0]).toEqual({
      indexes: ["preview.scalar.mcp.sales_claim"],
      blobs: [
        "preview",
        "scalar.mcp.sales_claim",
        "error",
        "throttled",
        first.traceId,
        first.spanId,
        first.parentSpanId,
      ],
      doubles: [45, 429, 2, Number(first.endTimeUnixNano.slice(0, 13))],
    });
    expect(parse(packet([span()]), "live")?.[0].blobs[0]).toBe("live");
    sink.mockImplementationOnce(() => {
      throw new Error("private");
    });
    const r = await send(packet([span()]));
    expect(r.status).toBe(503);
    expect(await r.text()).toBe("");
  });
});

it.runIf(process.env.SCALAR_MEASURE_TRACES === "1")(
  "processes 256,000 signed synthetic spans in memory",
  async () => {
    // No network or cloud writes. Include stream parsing and signature verification.
    const runs = 2000;
    const points = Array.from({ length: TRACE_BATCH }, (_, i) => span(i + 1));
    const data = JSON.stringify(packet(points));
    const samples: number[] = [];
    const wall = performance.now();
    let written = 0;
    const measure = {
      writeDataPoint: () => {
        written++;
      },
    };
    for (let i = 0; i < runs; i++) {
      const started = performance.now();
      const response = await send(data, token, { TRACES: measure });
      samples.push(performance.now() - started);
      if (response.status !== 200) throw new Error("Rejected batch " + i);
    }
    const elapsedMs = performance.now() - wall;
    expect(written).toBe(runs * TRACE_BATCH);
    samples.sort((a, b) => a - b);
    const quantile = (p: number) => Number(samples[Math.ceil(samples.length * p) - 1].toFixed(3));
    console.log(
      "Scalar local receiver",
      JSON.stringify({
        runs,
        written,
        bytes: Buffer.byteLength(data),
        elapsedMs: Math.round(elapsedMs),
        batchMs: { p50: quantile(0.5), p95: quantile(0.95), p99: quantile(0.99) },
        perSecond: Math.round((1000 * written) / elapsedMs),
      }),
    );
  },
  120000,
);
