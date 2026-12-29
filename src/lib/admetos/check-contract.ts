// Fixed public contracts only. A recorded observation is not a customer
// request, an uptime interval or a successful authenticated session.
export const STAGES = ["live", "preview"] as const;
export type Stage = (typeof STAGES)[number];
export const SITES: Record<Stage, string> = {
  live: "https://www.tryscalar.xyz",
  preview: "https://scalar-sales-preview.vercel.app",
};

export const PROBES = [
  ["homepage", "/", 200, "Site"],
  ["health", "/api/health", 200, "Health report"],
  ["discovery", "/.well-known/oauth-protected-resource", 200, "OAuth discovery"],
  ["mcp_challenge", "/api/mcp/mcp", 401, "MCP access check"],
  ["manifest", "/.well-known/admetos-app.json", 200, "Admetos manifest"],
  ["skills", "/.well-known/agent-skills/index.json", 200, "Agent skills"],
] as const;
export type Probe = (typeof PROBES)[number][0];
export const RESULTS = ["ok", "http", "document", "challenge", "network", "timeout", "size"] as const;
export type ProbeResult = (typeof RESULTS)[number];
export type Reading = [status: number, elapsedMs: number, result: ProbeResult];
export type Observation = { slot: number; measured: number; readings: Reading[] };
export type History = { schema: "scalar.availability.v1"; stage: Stage; at: number; samples: Observation[] };

export const STEP = 15 * 60_000;
export const PER_DAY = 96;
export const GRACE = 2 * 60_000;
export const MAX_HISTORY = 2 * PER_DAY;
const offset = 7 * 60_000;
export const scheduledSlot = (ms: number) => Math.floor((ms - offset) / STEP) * STEP + offset;
export const dueSlot = (ms: number) => scheduledSlot(ms - GRACE);

export function isReading(value: unknown, index: number): value is Reading {
  if (!Array.isArray(value) || value.length !== 3 || !PROBES[index]) return false;
  const [status, elapsed, reason] = value;
  if (
    !Number.isInteger(elapsed) ||
    elapsed < 0 ||
    elapsed > 60_000 ||
    !Number.isInteger(status) ||
    !RESULTS.includes(reason)
  )
    return false;
  if (reason === "network" || reason === "timeout") return status === 0;
  if (status < 100 || status > 599) return false;
  const [name, , expected] = PROBES[index];
  if (status !== expected) return reason === "http";
  if (reason === "ok") return true;
  if (name === "mcp_challenge") return reason === "challenge";
  return reason === "document" || (name !== "homepage" && reason === "size");
}

// Never forward unexpected fields even if the storage representation changes.
export function observation(slot: unknown, measured: unknown, readings: unknown): Observation {
  if (
    typeof slot !== "number" ||
    !Number.isSafeInteger(slot) ||
    slot < 0 ||
    scheduledSlot(slot) !== slot ||
    typeof measured !== "number" ||
    !Number.isSafeInteger(measured) ||
    measured < slot ||
    measured >= slot + GRACE ||
    !Array.isArray(readings) ||
    readings.length !== PROBES.length ||
    !readings.every(isReading)
  )
    throw new Error("Invalid service observation");
  return { slot, measured, readings };
}
