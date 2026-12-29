// Only fixed public contracts. No forwarding, redirects, cookies, stored
// response bodies or bearer tokens. Six concurrent requests per stage.
import { GRACE, PROBES, SITES, STAGES, scheduledSlot } from "../../src/lib/admetos/check-contract";
import { save } from "./store";

const limit = 64 * 1024;
class Oversize extends Error {}
async function json(res) {
  if (Number(res.headers.get("content-length")) > limit) throw new Oversize();
  if (res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new Error("Expected JSON");
  if (!res.body) throw new Error("Empty response");
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    text = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) throw new Oversize();
      text += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

async function inspect(name, res, origin) {
  if (name === "homepage") return res.headers.get("content-type")?.toLowerCase().startsWith("text/html");
  if (name === "mcp_challenge") {
    const challenge = res.headers.get("www-authenticate") ?? "";
    return (
      challenge.startsWith("Bearer ") &&
      challenge.includes('resource_metadata="' + origin + '/.well-known/oauth-protected-resource"')
    );
  }
  const doc = await json(res);
  if (name === "discovery")
    return (
      doc.resource === origin + "/api/mcp/mcp" &&
      Array.isArray(doc.authorization_servers) &&
      doc.authorization_servers.includes(origin)
    );
  if (name === "health")
    return (
      typeof doc.ok === "boolean" &&
      Number.isInteger(doc.summary?.missing) &&
      Number.isInteger(doc.summary?.partial)
    );
  if (name === "manifest")
    return (
      doc.id === "scalar" &&
      doc.manifestVersion === 1 &&
      doc.homepage === origin &&
      doc.mcp?.url === origin + "/api/mcp/mcp" &&
      doc.auth?.redirectUris?.[0] === origin + "/api/auth/admetos/callback" &&
      Array.isArray(doc.mcp.tools) &&
      doc.mcp.tools.some((t) => t.name === "sales_operations" && t.effect === "read")
    );
  if (name === "skills")
    return (
      Array.isArray(doc.skills) &&
      doc.skills.some(
        (s) =>
          s.name === "scalar-mcp-agent" &&
          s.url === "./scalar-mcp-agent/SKILL.md" &&
          /^sha256:[a-f0-9]{64}$/.test(s.digest),
      )
    );
  return false;
}

export async function measure(request = fetch, stage = "live") {
  if (!STAGES.includes(stage)) throw new Error("Unknown deployment");
  const origin = SITES[stage];
  return Promise.all(
    PROBES.map(async ([name, path, expected]) => {
      const start = Date.now();
      const signal = AbortSignal.timeout(6000);
      let status = 0,
        reason = "network",
        res;
      try {
        res = await request(origin + path, {
          redirect: "manual",
          signal,
          headers: {
            "User-Agent": "Scalar-Availability/2.0",
            Accept: path === "/" ? "text/html" : "application/json, text/event-stream",
          },
        });
        status = res.status;
        if (status !== expected) reason = "http";
        else if (await inspect(name, res, origin)) reason = "ok";
        else reason = name === "mcp_challenge" ? "challenge" : "document";
      } catch (err) {
        if (signal.aborted || err?.name === "TimeoutError" || err?.name === "AbortError") {
          reason = "timeout";
          status = 0;
        } else if (err instanceof Oversize) reason = "size";
        else reason = res ? "document" : "network";
      } finally {
        if (res?.body && !res.body.locked) void res.body.cancel().catch(() => {});
      }
      const elapsedMs = Math.min(60_000, Math.max(0, Date.now() - start));
      return { name, status, valid: reason === "ok", elapsedMs, reason };
    }),
  );
}

export async function monitor(controller, storage, request = fetch, clock = Date.now) {
  const slot = scheduledSlot(controller.scheduledTime);
  for (const stage of STAGES) {
    const measured = clock();
    if (!Number.isSafeInteger(slot) || measured < slot || measured >= slot + GRACE) {
      console.warn("Scalar monitor outside the scheduled interval");
      return;
    }
    const checks = await measure(request, stage);
    const ok = checks.every((c) => c.valid);
    console.log(JSON.stringify({ service: "scalar", event: "availability", stage, slot, ok, checks }));
    if (!ok) console.warn("Scalar public contract degraded (" + stage + ")");
    if (storage)
      await save(storage, stage, {
        slot,
        measured,
        readings: checks.map((c) => [c.status, c.elapsedMs, c.reason]),
      });
  }
}

const worker = {
  fetch() {
    return new Response(null, { status: 404 });
  },
  async scheduled(controller, env) {
    await monitor(controller, env.SERVICE_SAMPLES);
  },
};
export default worker;
