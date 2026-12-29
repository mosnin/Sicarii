import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { AUDIENCE } from "../../src/lib/admetos/span-wire";
import { loadHistory, type Samples } from "../availability/store";
import { parse, type Point } from "./parse";

export interface Config {
  VERCEL_TEAM_SLUG: string;
  VERCEL_TEAM_ID: string;
  VERCEL_PROJECT_ID: string;
  VERCEL_PROJECT_NAME: string;
  STAGE: "preview" | "live";
  SERVICE_SAMPLES?: Samples;
  TRACES: { writeDataPoint(point: Point): void };
}
const BYTE_LIMIT = 192 * 1024;
const options = { headers: { "cache-control": "no-store" } };
const empty = (status: number) => new Response(null, { ...options, status });
const slug = /^[a-z0-9][a-z0-9-]{0,62}$/;
function configured(env: Config) {
  return (
    (env.STAGE === "live" || env.STAGE === "preview") &&
    !!env.VERCEL_TEAM_SLUG &&
    slug.test(env.VERCEL_TEAM_SLUG) &&
    !!env.VERCEL_PROJECT_NAME &&
    slug.test(env.VERCEL_PROJECT_NAME) &&
    /^team_[a-zA-Z0-9]{6,64}$/.test(env.VERCEL_TEAM_ID) &&
    /^prj_[a-zA-Z0-9]{6,64}$/.test(env.VERCEL_PROJECT_ID) &&
    typeof env.TRACES?.writeDataPoint === "function"
  );
}

let cached: { issuer: string; keys: JWTVerifyGetKey } | undefined;
function keysFor(issuer: string) {
  if (cached?.issuer !== issuer) {
    cached = {
      issuer,
      keys: createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"), {
        timeoutDuration: 3000,
        cooldownDuration: 30000,
        cacheMaxAge: 600000,
      }),
    };
  }
  return cached.keys;
}

// Authenticate the service independently of any user or workspace session.
// The preview project also has a production alias. Pin the actual project ID.
async function allowed(request: Request, env: Config, keys: (issuer: string) => JWTVerifyGetKey) {
  const h = request.headers.get("authorization");
  if (!h || h.length > 8192 || !h.startsWith("Bearer ")) return false;
  const issuer = "https://oidc.vercel.com/" + env.VERCEL_TEAM_SLUG;
  const subject =
    "owner:" + env.VERCEL_TEAM_SLUG + ":project:" + env.VERCEL_PROJECT_NAME + ":environment:production";
  try {
    const { payload } = await jwtVerify(h.slice(7), keys(issuer), {
      issuer,
      subject,
      audience: AUDIENCE,
      algorithms: ["RS256"],
      requiredClaims: ["iat", "exp", "deployment_id", "owner_id", "project_id", "environment"],
      clockTolerance: 5,
    });
    return (
      payload.aud === AUDIENCE &&
      payload.owner_id === env.VERCEL_TEAM_ID &&
      payload.project_id === env.VERCEL_PROJECT_ID &&
      payload.environment === "production" &&
      typeof payload.iat === "number" &&
      payload.iat <= Date.now() / 1000 + 5 &&
      typeof payload.deployment_id === "string" &&
      /^dpl_[a-zA-Z0-9]{6,64}$/.test(payload.deployment_id)
    );
  } catch {
    return false;
  }
}
async function bounded(req: Request) {
  if (!req.body || Number(req.headers.get("content-length")) > BYTE_LIMIT) return null;
  const reader = req.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let source = "",
    bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return source + decoder.decode();
      bytes += value.byteLength;
      if (bytes > BYTE_LIMIT) {
        void reader.cancel().catch(() => {});
        return null;
      }
      source += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export async function receive(req: Request, env: Config, keys = keysFor) {
  const { origin, pathname, search } = new URL(req.url);
  if (origin !== AUDIENCE || search) return empty(404);
  if (pathname === "/health" && req.method === "GET") return empty(configured(env) ? 204 : 503);
  if (pathname === "/v1/availability") {
    if (req.method !== "GET") return empty(405);
    if (!configured(env) || !env.SERVICE_SAMPLES) return empty(503);
    if (!(await allowed(req, env, keys))) return empty(401);
    try {
      return Response.json(await loadHistory(env.SERVICE_SAMPLES, env.STAGE), options);
    } catch {
      return empty(503);
    }
  }
  if (pathname !== "/v1/traces") return empty(404);
  if (req.method !== "POST") return empty(405);
  if (!configured(env)) return empty(503);
  if (!(await allowed(req, env, keys))) return empty(401);
  if (
    req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json" ||
    req.headers.has("content-encoding")
  )
    return empty(415);
  let points: Point[] | null;
  try {
    const text = await bounded(req);
    if (text === null) return empty(413);
    points = parse(JSON.parse(text), env.STAGE);
  } catch {
    return empty(400);
  }
  if (!points) return empty(400);
  try {
    for (const p of points) env.TRACES.writeDataPoint(p);
    return Response.json({}, options);
  } catch {
    return empty(503);
  }
}
const worker = { fetch: (req: Request, env: Config) => receive(req, env) };
export default worker;
