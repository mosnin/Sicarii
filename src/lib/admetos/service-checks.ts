import { AUDIENCE, registrationOrigin, traceDestination } from "../deployment";
import {
  GRACE,
  MAX_HISTORY,
  PER_DAY,
  PROBES,
  SITES,
  STEP,
  dueSlot,
  observation,
  type Observation,
  type Stage,
} from "./check-contract";

function history(raw: unknown, stage: Stage, now: number) {
  if (!raw || typeof raw !== "object") throw new Error();
  const v = raw as Record<string, unknown>;
  if (
    v.schema !== "scalar.availability.v1" ||
    v.stage !== stage ||
    typeof v.at !== "number" ||
    !Number.isSafeInteger(v.at) ||
    Math.abs(v.at - now) > 60_000 ||
    !Array.isArray(v.samples) ||
    v.samples.length > MAX_HISTORY
  )
    throw new Error();
  const rows = new Map<number, Observation>();
  const last = dueSlot(v.at);
  for (const sample of v.samples) {
    const r = observation(sample.slot, sample.measured, sample.readings);
    if (rows.has(r.slot) || r.slot > last || r.slot <= last - MAX_HISTORY * STEP) throw new Error();
    rows.set(r.slot, r);
  }
  return { rows, at: v.at, last };
}

function percentile(ms: number[]) {
  if (!ms.length) return null;
  ms.sort((a, b) => a - b);
  return ms[Math.ceil(ms.length * 0.95) - 1];
}

// Never infer a successful interval from a missing observation. Latency
// summarizes expected responses only, including the correct MCP refusal.
export function summarizeServiceChecks(raw: unknown, stage: Stage, now = Date.now()) {
  const { rows, at, last } = history(raw, stage, now);
  const intervals = Array.from({ length: MAX_HISTORY }, (_, i) => rows.get(last - i * STEP));
  const current = intervals.slice(0, PER_DAY);
  const prior = intervals.slice(PER_DAY);
  const newest = current[0];
  const observed = current.filter(Boolean).length;
  const previous = prior.filter(Boolean).length;
  const checks = PROBES.map(([name], index) => {
    const samples = current.flatMap((row) => (row ? [row.readings[index]] : []));
    const failed = current.filter((row) => row && row.readings[index][2] !== "ok");
    const lastFailure = failed[0];
    const latest = newest?.readings[index];
    return {
      name,
      status: latest?.[0] ?? null,
      result: latest?.[2] ?? null,
      latencyMs: latest?.[1] ?? null,
      passed: samples.length - failed.length,
      priorPassed: prior.filter((row) => row?.readings[index][2] === "ok").length,
      p95Ms: percentile(samples.filter((sample) => sample[2] === "ok").map((sample) => sample[1])),
      lastFailure: lastFailure
        ? {
            at: lastFailure.measured,
            status: lastFailure.readings[index][0],
            result: lastFailure.readings[index][2],
          }
        : null,
    };
  });
  return {
    stage,
    at,
    last,
    next: last + STEP + GRACE,
    observed,
    previous,
    expected: PER_DAY,
    latest: [...intervals].find(Boolean)?.measured ?? null,
    // Count individual slots with all probes passing. A failed probe may
    // indicate a configuration change while the site remains reachable.
    allPassed: current.filter((r) => r?.readings.every(([, , reason]) => reason === "ok")).length,
    checks,
  };
}
export type ServiceReport = ReturnType<typeof summarizeServiceChecks>;
export type ServiceView =
  | { state: "available"; report: ServiceReport }
  | { state: "unconfigured" | "unavailable" };

async function body(res: Response) {
  const cap = 64 * 1024;
  if (
    !res.ok ||
    res.redirected ||
    res.headers.get("content-type")?.split(";")[0] !== "application/json" ||
    Number(res.headers.get("content-length")) > cap ||
    !res.body
  ) {
    void res.body?.cancel().catch(() => {});
    throw new Error();
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf8", { fatal: true });
  let text = "",
    size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > cap) throw new Error();
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function serviceChecks(
  env: Record<string, string | undefined> = process.env,
): Promise<ServiceView> {
  const destination = traceDestination(env);
  const site = registrationOrigin(env, SITES.live);
  if (!destination?.identity || (site !== SITES.preview && site !== SITES.live))
    return { state: "unconfigured" };
  const stage: Stage = site === SITES.preview ? "preview" : "live";
  try {
    const signal = AbortSignal.timeout(5000);
    const { getVercelOidcToken } = await import("@vercel/oidc");
    const jwt = await getVercelOidcToken({ audience: AUDIENCE, signal });
    if (!jwt) throw new Error();
    const res = await fetch(AUDIENCE + "/v1/availability", {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal,
      headers: { authorization: "Bearer " + jwt, accept: "application/json" },
    });
    return { state: "available", report: summarizeServiceChecks(await body(res), stage) };
  } catch {
    return { state: "unavailable" };
  }
}
