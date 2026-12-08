import { SignJWT, jwtVerify } from "jose";

/**
 * Scalar's first-party session for people who signed in with Admetos: an
 * HS256 JWT in an httpOnly cookie naming the person (users.id) and their
 * admetos_sessions row. The signature alone is what the proxy checks; every
 * server-side read of the current user (src/lib/auth-utils.ts) also requires
 * the row to be unrevoked and unexpired, so sign-out and back-channel logout
 * end the session before the cookie does.
 *
 * Keys are derived from ADMETOS_CLIENT_SECRET with HMAC under a fixed label,
 * one label per purpose, so no new secret has to be configured and rotating
 * the client secret signs everyone out. No Node-only imports (proxy-safe).
 */

export const SESSION_COOKIE = "scalar_admetos_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

const SESSION_AUDIENCE = "scalar:admetos-session";

export type KeyPurpose = "session" | "flow";

export async function deriveKey(clientSecret: string, purpose: KeyPurpose): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(clientSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`scalar:admetos:${purpose}:v1`));
  return new Uint8Array(mac);
}

export interface SessionClaims {
  /** users.id of the human. */
  userId: string;
  /** admetos_sessions.id */
  sessionId: string;
}

export async function signSessionToken(
  claims: SessionClaims,
  key: Uint8Array,
  expiresAt: Date,
): Promise<string> {
  return new SignJWT({ sid: claims.sessionId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.userId)
    .setAudience(SESSION_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(key);
}

/** Signature, audience and expiry only. Revocation is the caller's second check. */
export async function readSessionToken(
  token: string | undefined,
  key: Uint8Array,
): Promise<SessionClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      audience: SESSION_AUDIENCE,
    });
    if (typeof payload.sub !== "string" || typeof payload.sid !== "string") return null;
    return { userId: payload.sub, sessionId: payload.sid };
  } catch {
    return null;
  }
}

export function sessionCookieOptions(maxAge = SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}
