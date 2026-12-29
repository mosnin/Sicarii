import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GRACE,
  PER_DAY,
  PROBES,
  SITES,
  STEP,
  scheduledSlot,
  type Observation,
  type Reading,
} from "@/lib/admetos/check-contract";
import { serviceChecks, summarizeServiceChecks } from "@/lib/admetos/service-checks";
import { AUDIENCE, INGEST } from "@/lib/deployment";

const token = vi.hoisted(() => vi.fn());
vi.mock("@vercel/oidc", () => ({ getVercelOidcToken: token }));
const slot = scheduledSlot(Date.UTC(2026, 11, 29, 0, 8));
const at = slot + GRACE;
const read = (index: number, ms = 12): Observation => ({
  slot: slot - index * STEP,
  measured: slot - index * STEP + 42,
  readings: PROBES.map(([, , status]) => [status, ms, "ok"] as Reading),
});
const packet = (samples: Observation[]) => ({
  schema: "scalar.availability.v1",
  stage: "preview",
  at,
  samples,
});
const env = {
  VERCEL: "1",
  VERCEL_ENV: "production",
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: INGEST,
  NEXT_PUBLIC_APP_URL: SITES.preview,
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("Public service history through deployment identity", () => {
  it("keeps empty and stale periods distinct from failures or fresh passes", () => {
    const empty = summarizeServiceChecks(packet([]), "preview", at);
    expect(empty).toMatchObject({
      expected: 96,
      allPassed: 0,
      previous: 0,
      observed: 0,
      latest: null,
      next: at + STEP,
    });
    expect(empty.checks.every((c) => c.result === null && c.p95Ms === null)).toBe(true);
    const result = summarizeServiceChecks(packet([read(1), read(96), read(191)]), "preview", at);
    expect(result).toMatchObject({ allPassed: 1, observed: 1, previous: 2, latest: slot - STEP + 42 });
    expect(result.checks[0]).toMatchObject({
      result: null,
      status: null,
      latencyMs: null,
      passed: 1,
      priorPassed: 2,
    });
  });

  it("computes independent success counts and nearest-rank p95 for every endpoint", () => {
    const samples = Array.from({ length: 2 * PER_DAY }, (_, i) => read(i, i + 1));
    samples[0].readings[0] = [503, 4, "http"];
    samples[1].readings[1] = [0, 6000, "timeout"];
    samples[2].readings[0] = [200, 30000, "document"];
    samples[2].readings[2] = [403, 3, "http"];
    samples[PER_DAY].readings[2] = [0, 1, "network"];
    const result = summarizeServiceChecks(packet(samples.reverse()), "preview", at);
    expect(result).toMatchObject({ observed: 96, previous: 96, allPassed: 93, latest: slot + 42 });
    expect(result.checks[0]).toMatchObject({
      result: "http",
      status: 503,
      passed: 94,
      priorPassed: 96,
      p95Ms: 92,
      lastFailure: { at: slot + 42, status: 503 },
    });
    expect(result.checks[1]).toMatchObject({
      result: "ok",
      passed: 95,
      p95Ms: 92,
      lastFailure: { at: slot - STEP + 42, result: "timeout" },
    });
    expect(result.checks[2].priorPassed).toBe(95);
    expect(result.checks[3]).toMatchObject({
      result: "ok",
      status: 401,
      passed: 96,
      p95Ms: 92,
      lastFailure: null,
    });
  });

  it("rejects replayed, cross-environment, inconsistent and out-of-window reports", () => {
    for (const raw of [
      null,
      {},
      packet([read(0), read(0)]),
      packet([read(-1)]),
      packet([read(192)]),
      { ...packet([]), stage: "live" },
      { ...packet([]), schema: "next" },
      { ...packet([]), at: at - 61_000 },
      { ...packet([]), at: at + 61_000 },
      { ...packet([]), samples: [{ ...read(2), readings: [[404, 0, "ok"]] }] },
    ])
      expect(() => summarizeServiceChecks(raw, "preview", at)).toThrow();
    expect(
      JSON.stringify(summarizeServiceChecks({ ...packet([read(1)]), extra: "private" }, "preview", at)),
    ).not.toContain("private");
  });

  it("does not request an identity for an arbitrary collector, branch build or unpublished site", async () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    for (const patch of [
      { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://collector.fixture.test/v1/traces" },
      { VERCEL_ENV: "preview" },
      { VERCEL: "0" },
      { OTEL_EXPORTER_OTLP_HEADERS: "x-demo=a" },
      { NEXT_PUBLIC_APP_URL: "https://app.fixture.test" },
    ])
      expect(await serviceChecks({ ...env, ...patch })).toEqual({ state: "unconfigured" });
    expect(request).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
  });

  it("sends a workload identity only to the approved receiver and bounds the response", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    token.mockResolvedValue("test-only");
    const request = vi.fn().mockResolvedValueOnce(Response.json(packet([read(0)])));
    vi.stubGlobal("fetch", request);
    expect(await serviceChecks(env)).toMatchObject({
      state: "available",
      report: { stage: "preview", observed: 1 },
    });
    expect(request).toHaveBeenCalledWith(
      AUDIENCE + "/v1/availability",
      expect.objectContaining({
        redirect: "error",
        cache: "no-store",
        method: "GET",
        headers: { accept: "application/json", authorization: "Bearer test-only" },
      }),
    );
    for (const res of [
      new Response("private", { status: 401 }),
      new Response("s".repeat(65537), { headers: { "content-type": "application/json" } }),
      Response.json({ ...packet([]), stage: "live" }),
      Response.json({}),
      new Response("not json"),
    ]) {
      request.mockResolvedValueOnce(res);
      expect(await serviceChecks(env)).toEqual({ state: "unavailable" });
    }
    request.mockResolvedValueOnce(Response.json({ ...packet([read(1)]), stage: "live" }));
    expect(await serviceChecks({ ...env, NEXT_PUBLIC_APP_URL: SITES.live })).toMatchObject({
      state: "available",
      report: { stage: "live" },
    });
    token.mockRejectedValueOnce(new Error("private"));
    expect(await serviceChecks(env)).toEqual({ state: "unavailable" });
  });
});
