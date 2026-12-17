// What is left of the stateless OAuth layer that lived under /api/oauth/*.
// That layer issued codes with no consent screen and is gone; the only thing
// still read is the signed client_id it handed out, which carries its
// redirect URIs. The consented server at /oauth/* (lib/oauth-server.ts) turns a
// verified one into a real client row, so connectors registered back then can
// still reach the consent screen. Nothing here issues a code or a token.

import { jwtVerify, type JWTPayload } from "jose";

const enc = new TextEncoder();

function secret(): Uint8Array {
  const s = process.env.MCP_OAUTH_SECRET || process.env.CLERK_SECRET_KEY;
  if (!s) throw new Error("MCP_OAUTH_SECRET (or CLERK_SECRET_KEY) must be set for OAuth");
  return enc.encode(s);
}

type ClientClaims = JWTPayload & { typ: "client"; redirect_uris: string[] };

/** The redirect_uris bound into a signed client_id, or null if it isn't one. */
export async function clientRedirectUris(clientId: string): Promise<string[] | null> {
  if (!clientId) return null;
  let claims: ClientClaims;
  try {
    claims = (await jwtVerify(clientId, secret())).payload as ClientClaims;
  } catch {
    return null;
  }
  if (claims.typ !== "client" || !Array.isArray(claims.redirect_uris)) return null;
  return claims.redirect_uris.filter((u): u is string => typeof u === "string");
}
