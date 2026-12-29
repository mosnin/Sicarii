import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observed, observedBatch } from "@/lib/admetos/observability";
import { currentTraceparent } from "@/lib/admetos/trace";
import { destination, recorder, TraceQueue, traceStats } from "@/lib/admetos/trace-export";
import { OpError } from "@/lib/op-error";
import { APP, AUDIENCE, INGEST, TRACE_BATCH, TRACE_QUEUE, type Span } from "@/lib/admetos/span-wire";
import { parse } from "../workers/telemetry/parse";

const { schedule, identity } = vi.hoisted(() => ({ schedule: vi.fn(), identity: vi.fn() }));
vi.mock("next/server", () => ({ after: schedule }));
vi.mock("@vercel/oidc", () => ({ getVercelOidcToken: identity }));
const pending: (() => Promise<void>)[] = [];
const transmit = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const flush = async () => {
  await Promise.all(pending.splice(0).map((fn) => fn()));
};

beforeEach(() => {
  vi.stubEnv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", undefined);
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", undefined);
  vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", undefined);
  vi.stubEnv("OTEL_TRACES_SAMPLER_ARG", "1");
  vi.stubGlobal("fetch", transmit);
  transmit.mockImplementation(async () => Response.json({}));
  schedule.mockImplementation((fn) => pending.push(fn));
});
afterEach(async () => {
  await flush();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("bounded telemetry", () => {
  it("keeps propagation with no recorder, unsupported destinations or unsampled work", async () => {
    for (const url of [
      "",
      "http://collector.example",
      "file:///ignored",
      "https://user:pass@collector.example/",
      "not a url",
    ]) {
      vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", url);
      expect(destination()).toBeNull();
      await observed("scalar.health", async () => {
        expect(currentTraceparent()).toMatch(/^00-/);
      });
    }
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://collector.example");
    await observed("scalar.sales.private@example.invalid", async () => 42);
    await observed("scalar.health", async () => true, "00-" + "1".repeat(32) + "-" + "2".repeat(16) + "-00");
    expect(schedule).not.toHaveBeenCalled();
    expect(transmit).not.toHaveBeenCalled();
  });

  it("finishes the response before export and preserves a parent plus a real client span", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://generic.example/");
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "x-example=a%20b");
    const parent = "00-" + "1".repeat(32) + "-" + "2".repeat(16) + "-01";
    let inner = "";
    const result = await observed(
      "scalar.sales.prospects",
      async () => {
        const child = await observed(
          "scalar.integrations.research",
          async () => {
            inner = currentTraceparent()!;
            return Response.json({ mail: "private@example.invalid" }, { status: 429 });
          },
          currentTraceparent(),
          3,
        );
        return { isError: child.status === 429, content: "do not log" };
      },
      parent.toUpperCase(),
      2,
    );
    expect(result.isError).toBe(true);
    expect(transmit).not.toHaveBeenCalled();
    expect(traceStats()?.queued).toBe(2);
    await flush();
    expect(transmit).toHaveBeenCalledTimes(1);
    const [url, init] = transmit.mock.calls[0];
    expect(url).toBe("https://generic.example/v1/traces");
    expect(new Headers(init.headers).get("x-example")).toBe("a b");
    expect(init.redirect).toBe("error");
    expect(identity).not.toHaveBeenCalled();
    const body = String(init.body);
    expect(body).not.toMatch(/private@|do not log|x-example|collector/);
    const points = parse(JSON.parse(body), "preview")!;
    expect(points).toHaveLength(2);
    expect(points[0].blobs[5]).toBe(inner.split("-")[2]);
    expect(points[0].blobs[6]).toBe(points[1].blobs[5]);
    expect(points[0].blobs[3]).toBe("throttled");
    expect(points[0].doubles.slice(1, 3)).toEqual([429, 3]);
    expect(points[1].blobs[6]).toBe("2".repeat(16));
    expect(points[1].blobs[3]).toBe("tool_error");
  });

  it("records bounded worker totals without subject, destination or principal", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://generic.example/");
    const item = {
      sent: 5,
      errorCount: 1,
      userId: "never-disclose",
      subject: "mail content",
      to: "buyer@example.invalid",
    };
    const result = await observedBatch(
      "scalar.outreach.drain",
      async () => item,
      (r) => ({ checked: 9, completed: r.sent, flagged: 2, errors: r.errorCount, interrupted: true }),
    );
    expect(result).toBe(item);
    await flush();
    expect(transmit).toHaveBeenCalledTimes(1);
    const body = String(transmit.mock.calls[0][1].body);
    expect(body).not.toMatch(/buyer@|never-disclose|mail content/);
    const point = parse(JSON.parse(body), "preview")![0];
    expect(point.doubles.slice(4)).toEqual([9, 5, 2, 1, 1]);
    expect(point.blobs.slice(1, 4)).toEqual(["scalar.outreach.drain", "error", "unavailable"]);
  });
  it("never forwards service identity to a configurable or redirected collector", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", INGEST);
    expect(recorder()).toBeUndefined();
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", INGEST + "?q=ignored");
    expect(recorder()).toBeUndefined();
    vi.stubEnv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", INGEST);
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "x-test=ignored");
    expect(recorder()).toBeUndefined();
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", undefined);
    identity.mockResolvedValue("test-only");
    await observed("scalar.health", async () => Response.json({ ok: true }));
    await flush();
    expect(identity).toHaveBeenCalledWith({ audience: AUDIENCE, signal: expect.any(AbortSignal) });
    const [url, init] = transmit.mock.calls[0];
    expect(url).toBe(INGEST);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-only");
    expect(init.redirect).toBe("error");
    expect(String(init.body)).not.toContain("test-only");
  });

  it("cannot turn a rejected trace into a rejected operation or leak its exception", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://offline.example");
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    transmit.mockImplementationOnce(async () => {
      throw new Error("do not expose");
    });
    const error = new OpError("sensitive conflict", 409);
    await expect(
      observed("scalar.sales.claim", async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(await observed("scalar.health", async () => "still ok")).toBe("still ok");
    await flush();
    expect(transmit).toHaveBeenCalledTimes(1);
    expect(String(transmit.mock.calls[0][1].body)).toContain("conflict");
    expect(String(transmit.mock.calls[0][1].body)).not.toContain("sensitive");
    expect(traceStats()).toEqual({ queued: 0, dropped: 0, sent: 0, failed: 2 });
    expect(warned.mock.calls).toEqual([["scalar.trace_export_unavailable", 2]]);
  });

  it("caps the queue, drops oldest and coalesces concurrent flushes", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ids: number[] = [];
    const q = new TraceQueue(async (batch) => {
      expect(batch.length).toBeLessThanOrEqual(TRACE_BATCH);
      ids.push(...batch.map((v) => Number(v.spanId)));
    });
    const prototype: Span = {
      traceId: "a".repeat(32),
      spanId: "0",
      name: "scalar.health",
      kind: 2,
      startTimeUnixNano: "0",
      endTimeUnixNano: "1",
      attributes: [APP],
      status: { code: 1 },
    };
    for (let i = 0; i < TRACE_QUEUE + 9; i++) q.add({ ...prototype, spanId: String(i) });
    expect(q.stats().queued).toBe(TRACE_QUEUE);
    await Promise.all(Array.from({ length: 64 }, () => q.flush()));
    expect(ids).toEqual(Array.from({ length: TRACE_QUEUE }, (_, i) => i + 9));
    expect(q.stats()).toEqual({ queued: 0, dropped: 9, sent: TRACE_QUEUE, failed: 0 });
    expect(warn.mock.calls).toEqual([["scalar.trace_dropped", 9]]);
  });
});
