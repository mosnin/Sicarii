/**
 * "Sign in with Admetos" configuration.
 *
 * Admetos is a standard OpenID Connect issuer and the one account across its
 * family of products. Scalar is a confidential relying party: the server runs
 * the authorization code flow with PKCE S256, state and nonce, verifies the ID
 * and access tokens against the issuer's JWKS, and opens Scalar's own session
 * (see ./flow.ts and ./session.ts).
 *
 * On only when ADMETOS_ISSUER, ADMETOS_CLIENT_ID and ADMETOS_CLIENT_SECRET are
 * all set. On means Admetos is the ONLY sign-in: Clerk's forms are not shown
 * and Clerk sessions are not accepted. Off means nothing changes.
 *
 * No Prisma and no Node-only imports: the proxy reads this too.
 */

/** This app's id in its manifest (public/.well-known/admetos-app.json). */
export const ADMETOS_APP_ID = "scalar";

/** Scopes asked for at sign-in. `email` puts `email` + `email_verified` in the ID token. */
export const ADMETOS_SIGN_IN_SCOPES = ["openid", "profile", "email", "org:read"];

export const ADMETOS_ROUTE_PREFIX = "/api/auth/admetos";
export const ADMETOS_CALLBACK_PATH = `${ADMETOS_ROUTE_PREFIX}/callback`;
export const ADMETOS_LOGIN_PATH = `${ADMETOS_ROUTE_PREFIX}/login`;
export const ADMETOS_LOGOUT_PATH = `${ADMETOS_ROUTE_PREFIX}/logout`;
export const ADMETOS_BACKCHANNEL_PATH = `${ADMETOS_ROUTE_PREFIX}/backchannel-logout`;

const DEFAULT_SITE = "https://www.tryscalar.xyz";

export interface AdmetosConfig {
  /** No trailing slash; must equal the discovery document's `issuer`. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** RFC 8707 resource: the audience Admetos access tokens for this app carry. */
  audience: string;
  redirectUri: string;
  postLogoutRedirectUri: string;
}

export function appAudience(appId: string): string {
  return `urn:admetos:app:${appId}`;
}

type EnvSource = Record<string, string | undefined>;

/** The public origin Admetos redirects back to (the registered redirect URI's origin). */
export function siteOrigin(source: EnvSource = process.env): string {
  const raw = source.NEXT_PUBLIC_APP_URL?.trim() || DEFAULT_SITE;
  try {
    return new URL(raw).origin;
  } catch {
    return DEFAULT_SITE;
  }
}

export function admetosConfig(source: EnvSource = process.env): AdmetosConfig | null {
  const issuer = source.ADMETOS_ISSUER?.trim().replace(/\/+$/, "");
  const clientId = source.ADMETOS_CLIENT_ID?.trim();
  const clientSecret = source.ADMETOS_CLIENT_SECRET?.trim();
  if (!issuer || !clientId || !clientSecret) return null;
  const site = siteOrigin(source);
  return {
    issuer,
    clientId,
    clientSecret,
    audience: appAudience(ADMETOS_APP_ID),
    redirectUri: `${site}${ADMETOS_CALLBACK_PATH}`,
    postLogoutRedirectUri: `${site}/`,
  };
}

export function isAdmetosEnabled(source: EnvSource = process.env): boolean {
  return admetosConfig(source) !== null;
}

/**
 * Where to go after sign-in: a same-site path only. Accepts a relative path
 * ("/oauth/authorize?..."), or an absolute URL on `origin` (the OAuth server
 * hands /sign-in its own absolute URL), and reduces it to path + query. Anything
 * else, including "//host" and "/\\host", is the fallback.
 */
export function safeRedirectPath(
  value: string | null | undefined,
  origin: string,
  fallback = "/dashboard",
): string {
  if (!value) return fallback;
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return fallback;
  }
  if (url.origin !== origin) return fallback;
  const path = `${url.pathname}${url.search}`;
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return fallback;
  // Never loop back into the sign-in machinery.
  if (path.startsWith(ADMETOS_ROUTE_PREFIX) || path.startsWith("/sign-in") || path.startsWith("/sign-up")) {
    return fallback;
  }
  return path;
}
