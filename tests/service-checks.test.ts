import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, it, expect, vi } from "vitest";
import {
  GRACE,
  PER_DAY,
  PROBES,
  STEP,
  SITES,
  scheduledSlot,
  observation,
  type Reading,
} from "@/lib/admetos/check-contract";
import worker, { measure, monitor } from "../workers/availability/index.mjs";
import { loadHistory, save, type Samples } from "../workers/availability/store";
import manifest from "../public/.well-known/admetos-app.json";
import directory from "../public/.well-known/agent-skills/index.json";

const slot = scheduledSlot(Date.UTC(2026, 11, 29, 8, 14));
const headers = { "Content-type": "application/json" };
const expected = PROBES.map(([, , status]) => [status, 23, "ok"] as Reading);
const disposers: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposers.splice(0)) dispose();
});

function storage() {
  // Exercise the deployed DDL, upsert, deletion and history query in SQLite.
  // Node 22.18+ ships the driver. It postdates the app's Node declaration set.
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("workers/availability/schema.sql", "utf8"));
  disposers.push(() => db.close());
  const store: Samples = {
    prepare(text) {
      let params: (string | number)[] = [];
      return {
        bind(...args) {
          params = args;
          return this;
        },
        async all() {
          return { success: true, results: db.prepare(text).all(...params) };
        },
      };
    },
    async batch(batch) {
      return Promise.all(batch.map((query) => query.all()));
    },
  };
  return { db, store };
}

function reply(raw: URL | RequestInfo, init?: RequestInit) {
  const u = new URL(String(raw));
  expect(Object.values(SITES)).toContain(u.origin);
  expect(init?.redirect).toBe("manual");
  expect(new Headers(init?.headers).has("authorization")).toBe(false);
  expect(new Headers(init?.headers).has("cookie")).toBe(false);
  switch (u.pathname) {
    case "/":
      return new Response("<html/>", { headers: { "content-type": "text/html" } });
    case "/api/health":
      return Response.json({ ok: false, summary: { missing: 2, partial: 0 } });
    case "/.well-known/oauth-protected-resource":
      return Response.json({ resource: u.origin + "/api/mcp/mcp", authorization_servers: [u.origin] });
    case "/api/mcp/mcp":
      return new Response(null, {
        status: 401,
        headers: {
          "www-authenticate":
            'Bearer resource_metadata="' + u.origin + '/.well-known/oauth-protected-resource"',
        },
      });
    case "/.well-known/admetos-app.json":
      return new Response(JSON.stringify(manifest).replaceAll(SITES.live, u.origin), { headers });
    case "/.well-known/agent-skills/index.json":
      return Response.json(directory);
    default:
      throw new Error("Unexpected path");
  }
}
describe("Bounded Scalar public service observations", () => {
  it("checks only the fixed origins without trusting redirects or retaining customer content", async () => {
    const { db, store } = storage();
    const send = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => reply(url, init));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await monitor({ scheduledTime: slot }, store, send, () => slot + 1200);
    expect(worker.fetch().status).toBe(404);
    expect(send).toHaveBeenCalledTimes(12);
    expect(log).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(log.mock.calls)).not.toContain("https:");
    expect(db.prepare("SELECT count(*) n FROM scalar_service_samples").get().n).toBe(2);
    for (const stage of ["preview", "live"] as const) {
      const packet = await loadHistory(store, stage, slot + GRACE);
      expect(packet.stage).toBe(stage);
      expect(packet.samples).toHaveLength(1);
      expect(packet.samples[0].readings.map((x) => [x[0], x[2]])).toEqual(expected.map((x) => [x[0], x[2]]));
      expect((await loadHistory(store, stage, slot + GRACE - 1)).samples).toHaveLength(0);
    }
    await expect(measure(send, "untrusted")).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(12);
  });
  it("distinguishes network loss, throttling, bad documents, challenges and oversized streaming bodies", async () => {
    const failures = [
      async () => {
        throw new DOMException("Timeout", "TimeoutError");
      },
      async () => new Response("ignored personal data", { status: 429 }),
      async () =>
        Response.json({ resource: SITES.preview + "/api/mcp/mcp", authorization_servers: [SITES.preview] }),
      async () => new Response(null, { status: 401 }),
      async () => new Response("a".repeat(66000), { headers }),
      async () => {
        throw new Error("private");
      },
    ];
    let i = 0;
    const result = await measure(async () => failures[i++](), "live");
    expect(result.map((r) => r.reason)).toEqual([
      "timeout",
      "http",
      "document",
      "challenge",
      "size",
      "network",
    ]);
    expect(result.some((r) => r.valid)).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/personal data|private/);
    expect(() =>
      observation(
        slot,
        slot,
        result.map((c) => [c.status, c.elapsedMs, c.reason]),
      ),
    ).not.toThrow();
    const redirect = await measure(
      async () => new Response(null, { status: 307, headers: { location: SITES.preview } }),
    );
    expect(redirect.every((c) => c.reason === "http")).toBe(true);
  });
  it("keeps one result per scheduled check and never fills in a missing interval", async () => {
    const { store } = storage();
    const sample = { slot, measured: slot, readings: expected };
    await save(store, "live", sample);
    await save(store, "live", { ...sample, measured: slot + 1 });
    const next = slot + 2 * STEP;
    await save(store, "live", { ...sample, slot: next, measured: next });
    const at = next + GRACE;
    expect((await loadHistory(store, "live", at)).samples.map((s) => s.measured)).toEqual([next, slot]);
    expect((await loadHistory(store, "preview", at)).samples).toEqual([]);
    const send = vi.fn();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await monitor({ scheduledTime: next }, store, send, () => at);
    expect(send).not.toHaveBeenCalled();
    expect((await loadHistory(store, "live", at + 2 * PER_DAY * STEP)).samples).toEqual([]);
  });
  it("expires old samples and refuses malformed or unbounded readings", async () => {
    const { store, db } = storage();
    for (const at of [slot, slot + 14 * PER_DAY * STEP])
      await save(store, "live", { slot: at, measured: at, readings: expected });
    expect(db.prepare("SELECT count(*) n FROM scalar_service_samples").get().n).toBe(1);
    for (const input of [
      [200, 1, "private"],
      [401, -1, "ok"],
      [0, 1, "ok"],
      [200, 99, "http"],
      [200, 2, "ok", "secret"],
      [200, 100_000, "ok"],
    ])
      expect(() => observation(slot, slot, [input, ...expected.slice(1)])).toThrow();
    expect(() => observation(slot, slot + GRACE, expected)).toThrow();
    expect(() => observation(slot + 1, slot + 1, expected)).toThrow();
    expect(() => observation(slot, slot, expected.slice(1))).toThrow();
    db.prepare("UPDATE scalar_service_samples SET readings='[1,2,3,4,5,6]'").run();
    await expect(loadHistory(store, "live", slot + 14 * PER_DAY * STEP + GRACE)).rejects.toThrow();
  });
});
