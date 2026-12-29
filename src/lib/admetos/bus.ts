/**
 * The Admetos event bus, both directions. No Prisma: every network call goes
 * through an injected fetch, so the whole path runs offline
 * (tests/admetos-bus.test.ts).
 *
 * Inert unless ADMETOS_EVENTS_URL, ADMETOS_ISSUER, ADMETOS_CLIENT_ID and
 * ADMETOS_CLIENT_SECRET are all set. Consuming additionally needs
 * ADMETOS_WEBHOOK_SECRET_KEY (32 bytes, base64), which seals the signing
 * secrets the bus hands out once per subscription.
 *
 * Tokens are machine tokens (client credentials, one per org installation),
 * so the bus accepts only `actortype: system` with `actorid` = "scalar".
 */

import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { previewAccess, previewHook } from "../deployment";
import { publishVerdict } from "./delivery";
import { TRACEPARENT_HEADER, currentTraceparent, traceIdOf } from "./trace";
import { observed } from "./observability";

/** EVENTS_AUDIENCE in @admetos/contracts. */
export const EVENTS_AUDIENCE = "urn:admetos:events";
/** WEBHOOK_SIGNATURE_HEADER in @admetos/contracts. */
export const WEBHOOK_SIGNATURE_HEADER = "admetos-signature";
export const SIGNATURE_TOLERANCE_SECONDS = 300;
export const MAX_BODY_BYTES = 128 * 1024;
const TIMEOUT_MS = 10_000;

type Env = Record<string, string | undefined>;

export interface BusConfig {
  eventsUrl: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
}

export interface ConsumerConfig extends BusConfig {
  secretKey: Buffer;
}

/** An https URL, or plain http to this machine. */
export function usable(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

export function busConfig(env: Env = process.env): BusConfig | null {
  const eventsUrl = env.ADMETOS_EVENTS_URL?.trim();
  const issuer = env.ADMETOS_ISSUER?.trim();
  const clientId = env.ADMETOS_CLIENT_ID?.trim();
  const clientSecret = env.ADMETOS_CLIENT_SECRET?.trim();
  if (!eventsUrl || !issuer || !clientId || !clientSecret) return null;
  if (!previewAccess(env, eventsUrl) || !previewHook(env)) return null;
  if (!usable(eventsUrl) || !usable(issuer)) return null;
  return { eventsUrl: eventsUrl.replace(/\/+$/, ""), issuer: issuer.replace(/\/+$/, ""), clientId, clientSecret };
}

export function consumerConfig(env: Env = process.env): ConsumerConfig | null {
  const bus = busConfig(env);
  const raw = env.ADMETOS_WEBHOOK_SECRET_KEY?.trim();
  if (!bus || !raw) return null;
  const secretKey = Buffer.from(raw, "base64");
  return secretKey.length === 32 ? { ...bus, secretKey } : null;
}

// ── Machine tokens ──────────────────────────────────────────────────────

export type Outcome =
  | { kind: "ok" }
  /** Permanent: log it and stop. `code` names a safety refusal. */
  | { kind: "dropped"; reason: string; code?: SafetyRefusal }
  /** Transient: try again later. */
  | { kind: "retry"; reason: string };

export const TOKEN_REFRESH_MARGIN_MS = 30_000;
export const REFUSAL_TTL_MS = 5 * 60_000;

/** Per-org tokens and recent refusals, for as long as the process lives. */
export class TokenCache {
  private tokens = new Map<string, { token: string; expiresAt: number }>();
  private refused = new Map<string, number>();
  get(key: string, now: number): string | null {
    const hit = this.tokens.get(key);
    if (!hit) return null;
    if (now >= hit.expiresAt - TOKEN_REFRESH_MARGIN_MS) {
      this.tokens.delete(key);
      return null;
    }
    return hit.token;
  }
  set(key: string, token: string, expiresAt: number) {
    this.tokens.set(key, { token, expiresAt });
  }
  evict(key: string) {
    this.tokens.delete(key);
  }
  refuse(key: string, now: number) {
    this.refused.set(key, now + REFUSAL_TTL_MS);
  }
  isRefused(key: string, now: number): boolean {
    const until = this.refused.get(key);
    if (until === undefined) return false;
    if (now >= until) {
      this.refused.delete(key);
      return false;
    }
    return true;
  }
}

export interface BusDeps {
  fetch: typeof fetch;
  now: () => number;
  cache: TokenCache;
}

/**
 * Propagate the actual client span. Use a closed service label so neither
 * URL paths nor thrown provider text can leak into the logs.
 */
export async function timedFetch(
  doFetch: typeof fetch, url: string, init: RequestInit, timeoutMs = TIMEOUT_MS,
  service: "events" | "accounts" | "research" | "billing" = "events",
): Promise<Response> {
  return observed("scalar.integrations." + service, async () => {
    const parent = currentTraceparent()!;
    const headers = { ...((init.headers as Record<string, string> | undefined) ?? {}), [TRACEPARENT_HEADER]: parent };
    const line = `[admetos] ${service} trace=${traceIdOf(parent)}`;
    try {
      const res = await doFetch(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
      (res.ok ? console.info : console.warn)(`${line} -> ${res.status}`);
      return res;
    } catch (err) {
      console.warn(`${line} -> unavailable`);
      throw err;
    }
  }, currentTraceparent(), 3);
}

const transient = (status: number) => status === 429 || status >= 500;

/**
 * The bus's event-safety answers (Admetos ADR 0024) that no retry changes: a
 * chain over the hop limit, a cycle, an agent over its unlinked budget.
 */
export type SafetyRefusal = "hop_limit" | "cycle" | "unlinked_budget";

/** A safety refusal, or null. Only 422 `hop_limit`/`cycle` and 429 `unlinked_budget`; any other 429 is a rate limit. */
export function safetyRefusal(status: number, body: unknown): SafetyRefusal | null {
  const code = body && typeof body === "object" ? (body as { code?: unknown }).code : undefined;
  if (status === 422 && (code === "hop_limit" || code === "cycle")) return code;
  if (status === 429 && code === "unlinked_budget") return code;
  return null;
}
const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** RESEARCH_AUDIENCE in @admetos/contracts (ADR 0033). */
export const RESEARCH_AUDIENCE = "urn:admetos:research";
/** RESEARCH_SCOPES in @admetos/contracts, as one token asks for them. */
export const RESEARCH_TOKEN_SCOPE = "research:read research:run catalog:call";

export const BILLING_AUDIENCE = "urn:admetos:billing";
export type Scope = "wallet:read" | "wallet:charge" | "events:publish" | "events:subscribe" | "events:read" | typeof RESEARCH_TOKEN_SCOPE;
/** Each machine token is scoped to one service. */
export type Resource = typeof BILLING_AUDIENCE | typeof EVENTS_AUDIENCE | typeof RESEARCH_AUDIENCE;
export const tokenKey = (cfg: BusConfig, orgId: string, scope: Scope, resource: Resource = EVENTS_AUDIENCE) =>
  `${cfg.issuer}|${cfg.clientId}|${orgId}|${resource}|${scope}`;

export async function machineToken(
  cfg: BusConfig,
  orgId: string,
  scope: Scope,
  deps: BusDeps,
  resource: Resource = EVENTS_AUDIENCE,
): Promise<{ ok: true; token: string } | { ok: false; outcome: Outcome }> {
  const key = tokenKey(cfg, orgId, scope, resource);
  if (deps.cache.isRefused(key, deps.now())) return { ok: false, outcome: { kind: "dropped", reason: "installation refused (cached)" } };
  const cached = deps.cache.get(key, deps.now());
  if (cached) return { ok: true, token: cached };

  const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
  let res: Response;
  try {
    res = await timedFetch(deps.fetch, `${cfg.issuer}/oauth2/token`, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        authorization: `Basic ${Buffer.from(`${enc(cfg.clientId)}:${enc(cfg.clientSecret)}`).toString("base64")}`,
      },
      body: new URLSearchParams({ grant_type: "client_credentials", org: orgId, resource, scope }).toString(),
    }, TIMEOUT_MS, "accounts");
  } catch (err) {
    return { ok: false, outcome: { kind: "retry", reason: `token endpoint unreachable: ${describe(err)}` } };
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok && typeof json.access_token === "string" && json.access_token) {
    const ttl = typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in * 1000 : 5 * 60_000;
    deps.cache.set(key, json.access_token, deps.now() + ttl);
    return { ok: true, token: json.access_token };
  }
  if (transient(res.status)) return { ok: false, outcome: { kind: "retry", reason: `token endpoint HTTP ${res.status}` } };
  // No installation or a refused client: an answer, not an outage.
  deps.cache.refuse(key, deps.now());
  const code = typeof json.error === "string" ? json.error : `http_${res.status}`;
  return { ok: false, outcome: { kind: "dropped", reason: `installation refused: ${code}` } };
}

/**
 * One attempt at publishing one envelope. The caller owns retries. The token
 * mint and the publish run in the envelope's trace, so both calls carry it on.
 */
export async function publish(envelope: { orgid: string; traceparent?: string }, cfg: BusConfig, deps: BusDeps): Promise<Outcome> {
  const attempt = () => publishOnce(envelope, cfg, deps);
  return observed("scalar.events.publish", attempt, envelope.traceparent ?? currentTraceparent(), 4);
}

async function publishOnce(envelope: { orgid: string; traceparent?: string }, cfg: BusConfig, deps: BusDeps): Promise<Outcome> {
  const tok = await machineToken(cfg, envelope.orgid, "events:publish", deps);
  if (!tok.ok) return tok.outcome;
  let res: Response;
  try {
    res = await timedFetch(deps.fetch, `${cfg.eventsUrl}/v1/events`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tok.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ events: [envelope] }),
    });
  } catch (err) {
    return { kind: "retry", reason: `bus unreachable: ${describe(err)}` };
  }
  // The bus's answer, read as the delivery contract reads it (ADR 0060). The
  // reason names the status and a safety code, never the body.
  const body = res.ok ? null : await res.clone().json().catch(() => null);
  const verdict = publishVerdict(res.status, body);
  if (verdict === "published") return { kind: "ok" };
  if (res.status === 401) deps.cache.evict(tokenKey(cfg, envelope.orgid, "events:publish"));
  if (verdict === "retry") return { kind: "retry", reason: `bus HTTP ${res.status}` };
  const refused = safetyRefusal(res.status, body);
  return refused ? { kind: "dropped", reason: `bus HTTP ${res.status} ${refused}`, code: refused } : { kind: "dropped", reason: `bus HTTP ${res.status}` };
}

// ── Signing secrets at rest ─────────────────────────────────────────────

const SEALED = "v1:";

/** Additional data: a sealed secret cannot be moved to another org's row. */
export const secretAad = (orgId: string, subscriptionId: string) => `${orgId}/${subscriptionId}`;

/** `v1:` + base64(12-byte IV, AES-256-GCM ciphertext, 16-byte tag). */
export function sealSecret(key: Buffer, plaintext: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return SEALED + Buffer.concat([iv, ct, c.getAuthTag()]).toString("base64");
}

/** Null when the value is not ours (wrong key, wrong row, tampered). */
export function openSecret(key: Buffer, sealed: string, aad: string): string | null {
  if (!sealed.startsWith(SEALED)) return null;
  const raw = Buffer.from(sealed.slice(SEALED.length), "base64");
  if (raw.length < 12 + 16 + 1) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ── Signatures ──────────────────────────────────────────────────────────

const hmacHex = (secret: string, message: string) => createHmac("sha256", secret).update(message).digest("hex");

/** `t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`, as the bus signs. */
export function signWebhook(secret: string, rawBody: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  return `t=${nowSeconds},v1=${hmacHex(secret, `${nowSeconds}.${rawBody}`)}`;
}

export type SignatureCheck = "ok" | "missing" | "malformed" | "stale" | "bad";

/** Against every secret the org's subscriptions hold. Freshness first. */
export function checkSignature(
  secrets: readonly string[],
  rawBody: string,
  header: string | null | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): SignatureCheck {
  if (!header) return "missing";
  const parts = new Map<string, string>();
  for (const kv of header.split(",")) {
    const i = kv.indexOf("=");
    if (i > 0) parts.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
  }
  const t = Number(parts.get("t"));
  const v1 = parts.get("v1");
  if (!Number.isInteger(t) || !v1 || !/^[0-9a-f]{64}$/.test(v1)) return "malformed";
  if (Math.abs(nowSeconds - t) > SIGNATURE_TOLERANCE_SECONDS) return "stale";
  const want = Buffer.from(v1, "hex");
  for (const secret of secrets) {
    if (timingSafeEqual(Buffer.from(hmacHex(secret, `${t}.${rawBody}`), "hex"), want)) return "ok";
  }
  return "bad";
}

// ── Inbound envelopes ───────────────────────────────────────────────────

/** The attributes Scalar reads. Unsigned input until checkSignature says ok. */
export interface InboundEnvelope {
  time?: string;
  id: string;
  type: string;
  orgid: string;
  /** adm://<app> or adm://<app>/<instance>: who published it. */
  source?: string;
  subject?: string;
  data: Record<string, unknown>;
  /** The chain this event belongs to (ADR 0024): its origin's id. Absent on an origin event. */
  correlationid?: string;
  /** Derived hops since the origin, 0 or absent at the origin. */
  hopcount?: number;
  /** Set by the bus: the event's position among its subject's events in the org, from 1. */
  subjectseq?: number;
}

const wholeAtLeast = (v: unknown, min: number) => (typeof v === "number" && Number.isSafeInteger(v) && v >= min ? v : undefined);

export function parseEnvelope(rawBody: string): InboundEnvelope | null {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const e = json as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 256 ? v : null);
  const id = str(e.id);
  const type = str(e.type);
  const orgid = str(e.orgid);
  if (e.specversion !== "1.0" || !id || !type || !orgid) return null;
  const data = e.data && typeof e.data === "object" && !Array.isArray(e.data) ? (e.data as Record<string, unknown>) : {};
  return {
    id,
    type,
    orgid,
    source: str(e.source) ?? undefined,
    time: str(e.time) ?? undefined,
    subject: str(e.subject) ?? undefined,
    data,
    correlationid: str(e.correlationid) ?? undefined,
    hopcount: wholeAtLeast(e.hopcount, 0),
    subjectseq: wholeAtLeast(e.subjectseq, 1),
  };
}

/** Peek at the org before verifying, only to choose which secrets to try. */
export function peekOrg(rawBody: string): string | null {
  return parseEnvelope(rawBody)?.orgid ?? null;
}
