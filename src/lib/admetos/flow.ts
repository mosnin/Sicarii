import { SignJWT, jwtVerify, type JWTVerifyGetKey } from "jose";

import { ADMETOS_SIGN_IN_SCOPES, type AdmetosConfig } from "./config";
import { SESSION_TTL_SECONDS } from "./session";
import type { AdmetosSignInResult, AdmetosStore } from "./store";
import {
  AdmetosError,
  authorizationUrl,
  constantTimeEqual,
  exchangeCode,
  pkceChallenge,
  randomToken,
  verifyAccessToken,
  verifyIdToken,
  verifyLogoutToken,
  type Discovery,
} from "./tokens";

/**
 * The relying-party flow, free of Next.js: start (state + nonce + PKCE into a
 * signed, short-lived cookie), complete (state check, code exchange, token
 * verification, provisioning), and back-channel logout. Route handlers under
 * src/app/api/auth/admetos are thin wrappers that read requests and set cookies.
 */

export const FLOW_COOKIE = "scalar_admetos_flow";
export const FLOW_COOKIE_PATH = "/api/auth/admetos";
export const FLOW_TTL_SECONDS = 600;

const FLOW_AUDIENCE = "scalar:admetos-flow";

interface FlowState {
  state: string;
  nonce: string;
  verifier: string;
  redirectTo: string;
  targetOrg?:string;
}

export async function startSignIn(opts: {
  config: AdmetosConfig;
  discovery: Discovery;
  key: Uint8Array;
  /** Already reduced to a same-site path by safeRedirectPath. */
  redirectTo: string;
  targetOrg?:string;
}): Promise<{ url: string; flowToken: string }> {
  const flow: FlowState = {
    state: randomToken(),
    nonce: randomToken(),
    verifier: randomToken(),
    redirectTo: opts.redirectTo,
    ...(opts.targetOrg?{targetOrg:opts.targetOrg}:{}),
  };
  const flowToken = await new SignJWT({ ...flow })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(FLOW_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${FLOW_TTL_SECONDS}s`)
    .sign(opts.key);
  const url = authorizationUrl({
    endpoint: opts.discovery.authorization_endpoint,
    clientId: opts.config.clientId,
    redirectUri: opts.config.redirectUri,
    scopes: ADMETOS_SIGN_IN_SCOPES,
    state: flow.state,
    nonce: flow.nonce,
    codeChallenge: await pkceChallenge(flow.verifier),
    resource: opts.config.audience,
  });
  if(flow.targetOrg){
    const selected=new URL(url);
    selected.searchParams.set("org_hint",flow.targetOrg);
    selected.searchParams.set("prompt","select_account");
    return {url:selected.toString(),flowToken};
  }
  return { url, flowToken };
}

async function readFlow(token: string | undefined, key: Uint8Array): Promise<FlowState> {
  if (!token) throw new AdmetosError("flow_missing");
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      audience: FLOW_AUDIENCE,
    });
    const { state, nonce, verifier, redirectTo, targetOrg } = payload as Record<string, unknown>;
    if (
      typeof state !== "string" ||
      typeof nonce !== "string" ||
      typeof verifier !== "string" ||
      (targetOrg!==undefined&&typeof targetOrg!=="string")||
      typeof redirectTo !== "string"
    ) {
      throw new Error("shape");
    }
    return { state, nonce, verifier, redirectTo,...(targetOrg?{targetOrg}:{}) };
  } catch {
    throw new AdmetosError("flow_invalid");
  }
}

export type CompleteResult =
  | ({ ok: true; redirectTo: string; expiresAt: Date } & AdmetosSignInResult)
  | { ok: false; reason: string };

export async function completeSignIn(opts: {
  config: AdmetosConfig;
  discovery: Discovery;
  jwks: JWTVerifyGetKey;
  store: AdmetosStore;
  key: Uint8Array;
  query: URLSearchParams;
  flowToken: string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}): Promise<CompleteResult> {
  try {
    const flow = await readFlow(opts.flowToken, opts.key);
    const state = opts.query.get("state");
    if (!state || !constantTimeEqual(state, flow.state)) throw new AdmetosError("state_mismatch");
    if (opts.query.get("error")) throw new AdmetosError("provider_error");
    const code = opts.query.get("code");
    if (!code) throw new AdmetosError("code_missing");

    const tokens = await exchangeCode({
      tokenEndpoint: opts.discovery.token_endpoint,
      clientId: opts.config.clientId,
      clientSecret: opts.config.clientSecret,
      code,
      redirectUri: opts.config.redirectUri,
      codeVerifier: flow.verifier,
      resource: opts.config.audience,
      fetchImpl: opts.fetchImpl,
    });

    const identity = await verifyIdToken(tokens.id_token, {
      jwks: opts.jwks,
      issuer: opts.config.issuer,
      clientId: opts.config.clientId,
      nonce: flow.nonce,
    });
    // The access token is authoritative for the org: exactly one per token.
    const access = await verifyAccessToken(tokens.access_token, {
      jwks: opts.jwks,
      issuer: opts.config.issuer,
      audience: opts.config.audience,
    });
    if (access.subject !== identity.subject) throw new AdmetosError("subject_mismatch");
    if(flow.targetOrg&&access.org.id!==flow.targetOrg)throw new AdmetosError("workspace_mismatch");

    const now = (opts.now ?? (() => new Date()))();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000);
    const result = await opts.store.signIn({
      issuer: opts.config.issuer,
      subject: identity.subject,
      email: identity.email,
      emailVerified: identity.emailVerified,
      name: identity.name,
      sid: identity.sid ?? access.sid,
      org: access.org,
      expiresAt,
    });
    return { ok: true, redirectTo: flow.redirectTo, expiresAt, ...result };
  } catch (e) {
    if (e instanceof AdmetosError) return { ok: false, reason: e.reason };
    throw e;
  }
}

/** Back-channel logout: 200 when the token is valid (even if nothing matched), 400 otherwise. */
export async function backchannelLogout(opts: {
  config: AdmetosConfig;
  jwks: JWTVerifyGetKey;
  store: AdmetosStore;
  logoutToken: string | null;
}): Promise<{ status: 200 | 400; revoked: number; reason?: string }> {
  if (!opts.logoutToken) return { status: 400, revoked: 0, reason: "missing" };
  try {
    const target = await verifyLogoutToken(opts.logoutToken, {
      jwks: opts.jwks,
      issuer: opts.config.issuer,
      clientId: opts.config.clientId,
    });
    const revoked = await opts.store.logout({ issuer: opts.config.issuer, ...target });
    if (revoked === null) throw new AdmetosError("logout_token_replayed");
    return { status: 200, revoked };
  } catch (e) {
    if (e instanceof AdmetosError) return { status: 400, revoked: 0, reason: e.reason };
    throw e;
  }
}
