import { createRemoteJWKSet, customFetch, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { z } from "zod";

import type { PrismaClient } from "@/generated/prisma/client";

import { traceHeaders } from "./trace";

/**
 * The OpenID Connect half of Sign in with Admetos: discovery, PKCE, the
 * authorization URL, the code exchange, and verification of the three token
 * kinds Scalar receives (ID token, access token, back-channel logout token).
 * Nothing here touches cookies, and the only table read (retired signing keys)
 * is passed in, so every refusal is testable offline against a local key set.
 */

/** Admetos signs every token with ES256. Nothing else is accepted. */
const ALGORITHMS = ["ES256"];
const CLOCK_TOLERANCE_SECONDS = 30;
const HTTP_TIMEOUT_MS = 10_000;
const LOGOUT_TOKEN_MAX_AGE_SECONDS = 5 * 60;

export class AdmetosError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "AdmetosError";
  }
}

const SLUG = /^[a-z][a-z0-9-]*[a-z0-9]$/;

/** Exactly one org per token: the one the person picked at Admetos. */
export const OrgClaim = z.object({
  id: z.string().min(1).max(128),
  slug: z.string().min(2).max(40).regex(SLUG),
  name: z.string().min(1).max(200),
  role: z.enum(["owner", "admin", "member"]),
  /** Accounts' membership version (membership.ts). A malformed one reads as absent. */
  membershipVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().catch(undefined),
});
export type OrgClaim = z.infer<typeof OrgClaim>;

// ----------------------------------------------------------------- discovery

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

const DiscoverySchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  jwks_uri: z.string().url(),
  end_session_endpoint: z.string().url().optional(),
});

const discoveryCache = new Map<string, { value: Discovery; at: number }>();
const jwksCache = new Map<string, JWTVerifyGetKey>();
const DISCOVERY_TTL_MS = 60 * 60 * 1000;

/**
 * The issuer's discovery document. It must name the configured issuer exactly
 * (OIDC Discovery 4.3), or a misconfigured host could hand us someone else's
 * keys and endpoints.
 */
export async function discover(issuer: string, fetchImpl: typeof fetch = fetch): Promise<Discovery> {
  const hit = discoveryCache.get(issuer);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL_MS) return hit.value;
  let body: unknown;
  try {
    const res = await fetchImpl(`${issuer}/.well-known/openid-configuration`, {
      headers: { accept: "application/json", ...traceHeaders() },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!res.ok) throw new AdmetosError("discovery_failed");
    body = await res.json();
  } catch (e) {
    if (e instanceof AdmetosError) throw e;
    throw new AdmetosError("discovery_failed");
  }
  const parsed = DiscoverySchema.safeParse(body);
  if (!parsed.success || parsed.data.issuer !== issuer) {
    throw new AdmetosError("discovery_invalid");
  }
  discoveryCache.set(issuer, { value: parsed.data, at: Date.now() });
  return parsed.data;
}

/**
 * ADR 0028: a key Accounts retires leaves its JWKS at once, so a cached set
 * may hold it for no longer than two minutes (jose's default is ten). A kid
 * the set does not hold still refetches it at once, at most every 30 seconds.
 */
export const JWKS_CACHE_MAX_AGE_MS = 120_000;
export const JWKS_COOLDOWN_MS = 30_000;
/**
 * Kids this instance already knows Accounts retired. The table is the record
 * every instance shares; this only saves rereading a kid known to be retired,
 * which never comes back. Retirements are rare; the oldest goes past this.
 */
const RETIRED_MAX = 64;
const retiredKids = new Set<string>();

/** The table of retired signing keys (admetos_retired_keys). */
export type RetiredKeyStore = Pick<PrismaClient, "admetosRetiredKey">;

/**
 * The issuer's key set, from the jwks_uri discovery named. A kid Accounts
 * retired is refused whatever the cached set still holds, on whichever
 * instance the retirement event reached.
 */
export function remoteJwks(jwksUri: string, retired: RetiredKeyStore): JWTVerifyGetKey {
  return async (header, token) => {
    const kid = header.kid;
    if (kid !== undefined) {
      if (retiredKids.has(kid)) throw new errors.JWKSNoMatchingKey();
      if (await retired.admetosRetiredKey.findUnique({ where: { kid }, select: { kid: true } })) {
        rememberRetired(kid);
        throw new errors.JWKSNoMatchingKey();
      }
    }
    let jwks = jwksCache.get(jwksUri);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(jwksUri), {
        timeoutDuration: HTTP_TIMEOUT_MS,
        cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
        cooldownDuration: JWKS_COOLDOWN_MS,
        // A key-set refresh joins the trace of the request that needed it.
        [customFetch]: (url, init) => {
          const headers = new Headers(init.headers);
          for (const [k, v] of Object.entries(traceHeaders())) headers.set(k, v);
          return fetch(url, { ...init, headers });
        },
      });
      jwksCache.set(jwksUri, jwks);
    }
    return jwks(header, token);
  };
}

function rememberRetired(kid: string): void {
  retiredKids.delete(kid);
  retiredKids.add(kid);
  if (retiredKids.size > RETIRED_MAX) retiredKids.delete(retiredKids.values().next().value as string);
}

/**
 * Accounts retired a signing key that may be stolen: record its kid for every
 * instance, refuse it here from now on, and drop every cached set so the next
 * verification fetches it again.
 */
export async function retireSigningKey(db: RetiredKeyStore, kid: string): Promise<void> {
  await db.admetosRetiredKey.upsert({ where: { kid }, create: { kid }, update: {} });
  rememberRetired(kid);
  jwksCache.clear();
}

/** Tests: start from no cached sets and no retired kids. */
export function resetKeyCaches(): void {
  jwksCache.clear();
  retiredKids.clear();
}

// ----------------------------------------------------------------- PKCE + URL

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export function authorizationUrl(opts: {
  endpoint: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  nonce: string;
  codeChallenge: string;
  resource: string;
}): string {
  const url = new URL(opts.endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    scope: opts.scopes.join(" "),
    state: opts.state,
    nonce: opts.nonce,
    code_challenge: opts.codeChallenge,
    code_challenge_method: "S256",
    resource: opts.resource,
  }).toString();
  return url.toString();
}

// ----------------------------------------------------------------- exchange

export interface TokenResponse {
  id_token: string;
  access_token: string;
}

/** Authorization code + PKCE verifier for tokens, with the app's resource (RFC 8707). */
export async function exchangeCode(opts: {
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  resource: string;
  fetchImpl?: typeof fetch;
}): Promise<TokenResponse> {
  const basic = btoa(`${encodeURIComponent(opts.clientId)}:${encodeURIComponent(opts.clientSecret)}`);
  let body: Record<string, unknown>;
  try {
    const res = await (opts.fetchImpl ?? fetch)(opts.tokenEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        authorization: `Basic ${basic}`,
        ...traceHeaders(),
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: opts.code,
        redirect_uri: opts.redirectUri,
        code_verifier: opts.codeVerifier,
        client_id: opts.clientId,
        resource: opts.resource,
      }).toString(),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!res.ok) throw new AdmetosError("token_exchange_failed");
    body = (await res.json()) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof AdmetosError) throw e;
    throw new AdmetosError("token_exchange_failed");
  }
  if (typeof body.id_token !== "string") throw new AdmetosError("no_id_token");
  // The access token carries the org this sign-in is scoped to; no org, no session.
  if (typeof body.access_token !== "string") throw new AdmetosError("no_access_token");
  return { id_token: body.id_token, access_token: body.access_token };
}

// ----------------------------------------------------------------- verification

async function verify(
  token: string,
  jwks: JWTVerifyGetKey,
  issuer: string,
  audience: string,
  maxTokenAge?: string,
) {
  try {
    return await jwtVerify(token, jwks, {
      issuer,
      audience,
      algorithms: ALGORITHMS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      ...(maxTokenAge ? { maxTokenAge } : {}),
    });
  } catch {
    throw new AdmetosError("invalid_token");
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseOrg(payload: JWTPayload): OrgClaim | null {
  if (payload.org === undefined) return null;
  const org = OrgClaim.safeParse(payload.org);
  if (!org.success) throw new AdmetosError("org_invalid");
  return org.data;
}

export interface VerifiedIdentity {
  subject: string;
  /** Lowercased. Trusted for linking only together with `emailVerified`. */
  email: string;
  /** True only for `email_verified: true` (the boolean, not the string). */
  emailVerified: boolean;
  name: string | null;
  sid: string | null;
}

/** OIDC Core 3.1.3.7: signature, iss, aud, exp, azp, nonce. An email is required. */
export async function verifyIdToken(
  token: string,
  opts: { jwks: JWTVerifyGetKey; issuer: string; clientId: string; nonce: string },
): Promise<VerifiedIdentity> {
  const { payload } = await verify(token, opts.jwks, opts.issuer, opts.clientId);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (aud.length > 1 && payload.azp !== opts.clientId) throw new AdmetosError("azp_mismatch");
  if (typeof payload.nonce !== "string" || !constantTimeEqual(payload.nonce, opts.nonce)) {
    throw new AdmetosError("nonce_mismatch");
  }
  if (typeof payload.sub !== "string" || !payload.sub) throw new AdmetosError("no_subject");
  const email = z.string().email().max(320).safeParse(payload.email);
  if (!email.success) throw new AdmetosError("email_missing");
  return {
    subject: payload.sub,
    email: email.data.toLowerCase(),
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === "string" ? payload.name.slice(0, 200) : null,
    sid: typeof payload.sid === "string" && payload.sid ? payload.sid : null,
  };
}

/** RFC 9068: typ at+jwt, aud `urn:admetos:app:scalar`, exactly one org. */
export async function verifyAccessToken(
  token: string,
  opts: { jwks: JWTVerifyGetKey; issuer: string; audience: string },
): Promise<{ subject: string; org: OrgClaim; sid: string | null }> {
  const { payload, protectedHeader } = await verify(token, opts.jwks, opts.issuer, opts.audience);
  if (protectedHeader.typ?.toLowerCase() !== "at+jwt") throw new AdmetosError("not_access_token");
  const org = parseOrg(payload);
  if (!org || typeof payload.sub !== "string" || !payload.sub) throw new AdmetosError("org_missing");
  return {
    subject: payload.sub,
    org,
    sid: typeof payload.sid === "string" && payload.sid ? payload.sid : null,
  };
}

const BACKCHANNEL_EVENT = "http://schemas.openid.net/event/backchannel-logout";

export interface LogoutTarget {
  sid: string | null;
  sub: string | null;
  jti: string;
  /** When the token stops being acceptable; its replay record may be pruned after. */
  acceptableUntil: Date;
}

/** OIDC Back-Channel Logout 1.0 section 2.6. Replay (jti) is checked by the caller. */
export async function verifyLogoutToken(
  token: string,
  opts: { jwks: JWTVerifyGetKey; issuer: string; clientId: string },
): Promise<LogoutTarget> {
  const { payload, protectedHeader } = await verify(
    token,
    opts.jwks,
    opts.issuer,
    opts.clientId,
    `${LOGOUT_TOKEN_MAX_AGE_SECONDS}s`,
  );
  if (protectedHeader.typ && protectedHeader.typ.toLowerCase() !== "logout+jwt") {
    throw new AdmetosError("not_logout_token");
  }
  if ("nonce" in payload) throw new AdmetosError("logout_token_nonce");
  if (typeof payload.jti !== "string" || !payload.jti || typeof payload.iat !== "number") {
    throw new AdmetosError("logout_token_incomplete");
  }
  const events = payload.events as Record<string, unknown> | undefined;
  const event = events?.[BACKCHANNEL_EVENT];
  if (!event || typeof event !== "object") throw new AdmetosError("logout_event_missing");
  const sid = typeof payload.sid === "string" && payload.sid ? payload.sid : null;
  const sub = typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  if (!sid && !sub) throw new AdmetosError("logout_target_missing");
  const until = (payload.iat + LOGOUT_TOKEN_MAX_AGE_SECONDS + CLOCK_TOLERANCE_SECONDS) * 1000;
  return { sid, sub, jti: payload.jti, acceptableUntil: new Date(until) };
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
