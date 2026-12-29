import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

// Run the real Next adapter and consume its registration packet locally.
// No Inngest account, provider, database or HTTP server is involved.
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  [undefined, 1],
  ["16", 16],
  ["32", 32],
  ["17", 1],
] as const)("registers a single mail clock with bounded concurrency (%s)", async (width, limit) => {
  vi.stubEnv("INNGEST_DEV", "1");
  vi.stubEnv("INNGEST_ALLOW_IN_BAND_SYNC", "true");
  vi.stubEnv("SCALAR_DELIVERY_LANES", width);
  const external = vi.fn().mockRejectedValue(new Error("Unexpected outbound request"));
  vi.stubGlobal("fetch", external);
  const { PUT } = await import("@/app/api/inngest/route");
  const url = "http://localhost/api/inngest";
  const response = await PUT(
    new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-inngest-sync-kind": "in_band", host: "localhost" },
      body: JSON.stringify({ url }),
    }),
    {},
  );
  expect(external).not.toHaveBeenCalled();
  expect(response.status).toBe(200);
  const data = (await response.json()) as { functions: { id: string }[] };
  const clock = data.functions.filter((fn) => fn.id === "scalar-crm-outreach-send");
  expect(clock).toHaveLength(1);
  expect(clock[0]).toMatchObject({
    triggers: [{ cron: "*/5 * * * *" }],
    singleton: { mode: "skip" },
    concurrency: { limit },
  });
  expect(new Set(data.functions.map((f) => f.id)).size).toBe(data.functions.length);
});
