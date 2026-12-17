import { clerkClient } from "@clerk/nextjs/server";
import { cookies } from "next/headers";

import { prisma } from "@/lib/prisma";
import { admetosConfig, type AdmetosConfig } from "./config";
import { deriveKey, readSessionToken, SESSION_COOKIE } from "./session";
import { prismaAdmetosStore, type ActiveSession, type AdmetosStore, type LocalEmailCheck } from "./store";
import { discover, remoteJwks, type Discovery } from "./tokens";

/**
 * Wiring for the route handlers and the current-user resolver: the env config,
 * the Prisma store, and keys. Everything with logic lives in ./flow.ts,
 * ./store.ts and ./tokens.ts, which tests drive directly.
 */

/**
 * Clerk's own record of whether the existing account proved this mailbox.
 * Rows Clerk did not provision, a missing Clerk key, or any error: not proven.
 */
const clerkEmailVerified: LocalEmailCheck = async ({ clerkId, email }) => {
  if (!clerkId.startsWith("user_") || !process.env.CLERK_SECRET_KEY) return false;
  const user = await (await clerkClient()).users.getUser(clerkId);
  const wanted = email.trim().toLowerCase();
  return user.emailAddresses.some(
    (a) => a.emailAddress.toLowerCase() === wanted && a.verification?.status === "verified",
  );
};

export function admetosStore(): AdmetosStore {
  return prismaAdmetosStore(prisma, { emailVerifiedLocally: clerkEmailVerified });
}

export interface AdmetosRuntime {
  config: AdmetosConfig;
  discovery: Discovery;
  store: AdmetosStore;
  /** Signs the flow cookie. */
  flowKey: Uint8Array;
  /** Signs the session cookie. */
  sessionKey: Uint8Array;
}

/** Everything a route needs, or null when Admetos is off or its discovery is unreachable. */
export async function admetosRuntime(): Promise<AdmetosRuntime | null> {
  const config = admetosConfig();
  if (!config) return null;
  try {
    const discovery = await discover(config.issuer);
    return {
      config,
      discovery,
      store: admetosStore(),
      flowKey: await deriveKey(config.clientSecret, "flow"),
      sessionKey: await deriveKey(config.clientSecret, "session"),
    };
  } catch (e) {
    console.error("[admetos] discovery failed", e instanceof Error ? e.message : e);
    return null;
  }
}

export function jwksFor(runtime: AdmetosRuntime) {
  return remoteJwks(runtime.discovery.jwks_uri, prisma);
}

/** The session cookie's claims, signature checked, revocation not yet. */
export async function readAdmetosCookie() {
  const config = admetosConfig();
  if (!config) return null;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return readSessionToken(token, await deriveKey(config.clientSecret, "session"));
}

/**
 * The live Admetos session behind this request: cookie signature, then the
 * admetos_sessions row (unrevoked, unexpired, same person). Null otherwise.
 * Needs no network: discovery is not consulted.
 */
export async function currentAdmetosSession(): Promise<(ActiveSession & { sessionId: string }) | null> {
  const claims = await readAdmetosCookie();
  if (!claims) return null;
  const active = await admetosStore().activeSession(claims.sessionId, claims.userId);
  return active ? { ...active, sessionId: claims.sessionId } : null;
}
