// Use one rate store for a whole deployment. Changing stores during a
// failure would silently give every caller another allowance.
import { Redis } from "@upstash/redis";
import { rateLimitBackend } from "@/lib/env-doctor";

interface RateLimitResult {
  success: boolean;
  remaining: number;
  resetAt: number;
}

/* ------------------------- In-memory fallback ------------------------- */

const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

// Clean up old entries every 60s.
if (typeof globalThis !== "undefined") {
  setInterval(() => {
    const now = Date.now();
    for (const [key, value] of rateLimitMap) {
      if (value.resetAt < now) rateLimitMap.delete(key);
    }
  }, 60_000).unref?.();
}

function memoryCheck(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  const entry = rateLimitMap.get(key);

  if (!entry || entry.resetAt <= now) {
    rateLimitMap.set(key, { count: 1, resetAt: now + windowMs });
    return { success: true, remaining: limit - 1, resetAt: now + windowMs };
  }

  entry.count++;
  if (entry.count > limit) return { success: false, remaining: 0, resetAt: entry.resetAt };
  return { success: true, remaining: limit - entry.count, resetAt: entry.resetAt };
}

/* Shared counters */

const backend=rateLimitBackend(process.env);
function createRedis(){
  if(backend!=="upstash")return null;
  try{
    return new Redis({url:process.env.UPSTASH_REDIS_REST_URL!,token:process.env.UPSTASH_REDIS_REST_TOKEN!});
  }catch{return null;}
}
const redis=createRedis();
let reportAfter=0;
const retry=5;

function unavailable(key:string,limit:number,windowMs:number):RateLimitResult{
  const now=Date.now();
  if(now>=reportAfter){
    reportAfter=now+60000;
    console.error(JSON.stringify({event:"ratelimit.unavailable",backend,retrySeconds:retry}));
  }
  // A signed unsubscribe must remain available even when the rate store
  // is down. The health route exposes configuration status only.
  if(key.startsWith("unsubscribe:") || key.startsWith("health:")) return memoryCheck(key,limit,windowMs);
  return {success:false,remaining:0,resetAt:now+retry*1000};
}

export function isDurableRateLimit():boolean{
  return backend==="postgres" || redis!==null;
}

function checkParameters(limit:number,windowMs:number){
  if(!Number.isInteger(limit)||limit<1||limit>2147483647||!Number.isInteger(windowMs)||windowMs<1||windowMs>86400000){
    throw new RangeError("Expected a positive rate limit and a window of up to one day.");
  }
}

// One atomic round trip. Keep the existing bucket format for rolling
// deployments so mixed versions still observe one counter.
const consume = `
  local used = redis.call("INCR", KEYS[1])
  redis.call("EXPIRE", KEYS[1], ARGV[1])
  return used
`;

export async function checkRateLimit(key:string,limit:number,windowMs=60000):Promise<RateLimitResult>{
  checkParameters(limit,windowMs);
  if(backend==="memory")return memoryCheck(key,limit,windowMs);
  try{
    if(backend==="postgres"){
      const {takeWindow}=await import("./rate-windows");
      return await takeWindow(key,limit,windowMs);
    }
    if(redis){
      const slot=Math.floor(Date.now()/windowMs);
      const bucket=`rl:${key}:${slot}`;
      const count=await redis.eval<[number],number>(consume,[bucket],[Math.ceil(windowMs/1000)]);
      if(Number.isSafeInteger(count)&&count>0)return {
        success:count<=limit, remaining:Math.max(0,limit-count),resetAt:(slot+1)*windowMs
      };
    }
  }catch{
    // Never log request keys, backend URLs, request headers or raw errors.
  }
  return unavailable(key,limit,windowMs);
}

/* ------------------------- The refusal (ADR 0062) ------------------------- */

/** The stable code of every refusal for rate. */
export const RATE_LIMITED = "rate_limited";
/** The JSON-RPC error code of a refused MCP request (the Admetos gateway's). */
export const RATE_LIMITED_RPC_CODE = -32029;
/** Body caps by route class, in bytes. */
export const OAUTH_BODY_CAP = 16 * 1024;
export const MCP_BODY_CAP = 1024 * 1024;

/**
 * Credentials that resolve to nobody, per address: an unknown bearer on
 * /api/mcp. Every credential Scalar issues is long and random, so this does
 * not stop guessing; it bounds the lookups a flood of made-up keys costs and
 * makes the flood visible. A client retrying a stale key once a second fits.
 */
export const CREDENTIAL_FAILURES = { limit: 60, windowMs: 60_000 } as const;

/**
 * Whether `key` has spent `limit` in the current window, without counting:
 * the seconds to wait when it has, null when there is room. Same windows and
 * backend as checkRateLimit.
 */
export async function peekRateLimit(key:string,limit:number,windowMs=60000):Promise<number|null>{
  checkParameters(limit,windowMs);
  const now=Date.now();
  if(backend!=="memory"){
    try {
      if(backend==="postgres"){
        const {readWindow}=await import("./rate-windows");
        return await readWindow(key,limit,windowMs);
      }
      if(redis){
        const slot=Math.floor(now/windowMs);
        const count=Number((await redis.get<number>(`rl:${key}:${slot}`))??0);
        if(Number.isSafeInteger(count)&&count>=0)return count>=limit?retryAfterSeconds((slot+1)*windowMs,now):null;
      }
    } catch {
      // The same availability exceptions apply as for a charged request.
    }
    if(!key.startsWith("unsubscribe:")&&!key.startsWith("health:")) return retry;
  }
  const entry=rateLimitMap.get(key);
  if(!entry||entry.resetAt<=now)return null;
  return entry.count>=limit?retryAfterSeconds(entry.resetAt,now):null;
}

/** Whole seconds until `resetAt`, at least 1. */
export function retryAfterSeconds(resetAt: number, now = Date.now()): number {
  return Math.max(1, Math.ceil((resetAt - now) / 1000));
}

/**
 * The bucket an address counts in: IPv4 as is, IPv6 by its /64 (one
 * subscriber normally holds a whole /64). Vercel writes X-Forwarded-For with
 * the client's address first.
 */
export function clientAddress(req: Request): string {
  const v = (req.headers.get("x-forwarded-for")?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "").trim().toLowerCase();
  if (!v) return "unknown";
  if (!v.includes(":")) return v.slice(0, 64);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v);
  if (mapped) return mapped[1]!;
  const [head = "", tail] = v.split("::", 2);
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => (g || "0").replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * The refusal: 429, `Retry-After` in whole seconds and the same wait in the
 * body. A JSON-RPC request gets a JSON-RPC error with code -32029. A route
 * whose screen shows `error` passes `message`, and the code moves to `code`.
 */
export function rateLimitedResponse(
  retryAfter: number,
  opts: { rpcId?: string | number | null; headers?: Record<string, string>; description?: string; message?: string } = {},
): Response {
  const wait = Math.max(1, Math.ceil(retryAfter));
  const body =
    opts.rpcId !== undefined
      ? { jsonrpc: "2.0", id: opts.rpcId, error: { code: RATE_LIMITED_RPC_CODE, message: `Too many requests. Retry after ${wait} seconds.`, data: { error: RATE_LIMITED, retryAfter: wait } } }
      : opts.message !== undefined
        ? { error: opts.message, code: RATE_LIMITED, retryAfter: wait }
        : { error: RATE_LIMITED, error_description: opts.description ?? `Too many requests. Retry after ${wait} seconds.`, retryAfter: wait };
  return Response.json(body, { status: 429, headers: { ...opts.headers, "Cache-Control": "no-store", "Retry-After": String(wait) } });
}

/** The refusal for a checkRateLimit result that failed. */
export function refusal(result: RateLimitResult, opts: Parameters<typeof rateLimitedResponse>[1] = {}): Response {
  return rateLimitedResponse(retryAfterSeconds(result.resetAt), opts);
}

/**
 * The request with its body read up to `cap` bytes, or null when it is
 * larger, whatever Content-Length says. The copy keeps method, URL and
 * headers.
 */
export async function cappedRequest(req: Request, cap: number): Promise<Request | null> {
  if (Number(req.headers.get("content-length") ?? 0) > cap) return null;
  if (!req.body) return req;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  const headers = new Headers(req.headers);
  headers.delete("content-length");
  return new Request(req.url, { method: req.method, headers, body });
}

/** 413 for a body over its route's cap. */
export function bodyTooLarge(headers: Record<string, string> = {}): Response {
  return Response.json({ error: "invalid_request", error_description: "Request body is too large" }, { status: 413, headers: { ...headers, "Cache-Control": "no-store" } });
}

/**
 * The credential gate (ADR 0062): `verify` resolves a credential or answers
 * null. Every credential is looked up, and one that resolves is always
 * passed through: an address is often shared (an office, a carrier NAT, a
 * proxy), so one client looping on a revoked token must not lock out the
 * valid callers behind it. A failure is counted per address; past the limit
 * a failure is refused with the wait instead of a plain 401, and the first
 * refusal in a window writes one `ratelimit.tripped` line (never the address).
 */
export async function gateCredential<T>(
  req: Request,
  surface: string,
  verify: () => Promise<T | null>,
): Promise<{ ok: true; value: T } | { ok: false; retryAfter?: number }> {
  const value = await verify();
  if (value !== null) return { ok: true, value };
  const key = `credential-failure:${clientAddress(req)}`;
  const counted = await checkRateLimit(key, CREDENTIAL_FAILURES.limit, CREDENTIAL_FAILURES.windowMs);
  if (counted.success) return { ok: false };
  if (!tripped.has(`${surface}:${key}:${counted.resetAt}`)) {
    if (tripped.size > 10_000) tripped.clear();
    tripped.add(`${surface}:${key}:${counted.resetAt}`);
    console.warn(JSON.stringify({ event: "ratelimit.tripped", class: "credential_failure", surface }));
  }
  return { ok: false, retryAfter: retryAfterSeconds(counted.resetAt) };
}

/** Windows that have already written their `ratelimit.tripped` line. */
const tripped = new Set<string>();
