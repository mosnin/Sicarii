import {
  bodyTooLarge,
  cappedRequest,
  checkRateLimit,
  clientAddress,
  OAUTH_BODY_CAP,
  refusal,
} from "@/lib/rate-limit";
import {
  DEFAULT_SCOPES,
  SUPPORTED_SCOPES,
  narrowScopes,
  parseScopes,
  registerClient,
} from "@/lib/oauth-server";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
};

function isHttpsOrLoopback(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (uri.length > 2048 || /[\s#*]/.test(uri) || url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Dynamic Client Registration (RFC 7591) for public PKCE clients. It writes one
 * oauth_clients row and hands back an opaque client_id; there is no client
 * secret, because PKCE is what secures the exchange.
 *
 * Registering is not a grant of anything: a client still cannot read a byte
 * until a person approves it on the consent screen, and the redirect URIs it
 * pins here are the only addresses a code will ever be sent to. Capped per IP so
 * it cannot be used to fill the table.
 */
export async function POST(original: Request) {
  const limited = await checkRateLimit(`oauth-register:${clientAddress(original)}`, 20, 60 * 60_000);
  if (!limited.success)
    return refusal(limited, {
      headers: cors,
      description: "Too many client registrations from this address",
    });
  const req = await cappedRequest(original, OAUTH_BODY_CAP);
  if (!req) return bodyTooLarge(cors);

  const invalid = (error_description: string) =>
    Response.json({ error: "invalid_client_metadata", error_description }, { status: 400, headers: cors });
  const json = await req.json().catch(() => null);
  if (!json || typeof json !== "object" || Array.isArray(json)) return invalid("Expected a JSON object");
  const body = json as {
    redirect_uris?: unknown;
    client_name?: unknown;
    scope?: unknown;
    token_endpoint_auth_method?: unknown;
    grant_types?: unknown;
    response_types?: unknown;
  };
  if (
    "client_secret" in body ||
    (body.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== "none") ||
    (body.response_types !== undefined &&
      (!Array.isArray(body.response_types) ||
        body.response_types.length !== 1 ||
        body.response_types[0] !== "code")) ||
    (body.grant_types !== undefined &&
      (!Array.isArray(body.grant_types) ||
        !body.grant_types.includes("authorization_code") ||
        body.grant_types.some((value) => !["authorization_code", "refresh_token"].includes(value))))
  )
    return invalid("Use a public PKCE client with the authorization_code grant");
  const refresh = !Array.isArray(body.grant_types) || body.grant_types.includes("refresh_token");
  if (
    (body.scope !== undefined && typeof body.scope !== "string") ||
    (body.client_name !== undefined &&
      (typeof body.client_name !== "string" || /[\p{Cc}\p{Cf}]/u.test(body.client_name)))
  )
    return invalid("Invalid client name or scope");

  const redirectUris = Array.isArray(body.redirect_uris)
    ? body.redirect_uris
        .filter((u): u is string => typeof u === "string" && isHttpsOrLoopback(u))
        .slice(0, 10)
    : [];
  if (
    redirectUris.length === 0 ||
    !Array.isArray(body.redirect_uris) ||
    redirectUris.length !== body.redirect_uris.length
  ) {
    return Response.json(
      {
        error: "invalid_redirect_uri",
        error_description: "Register one to ten exact HTTPS or HTTP loopback return addresses",
      },
      { status: 400, headers: cors },
    );
  }

  const requested = parseScopes(typeof body.scope === "string" ? body.scope : null);
  // MCP clients commonly register before asking for a scope. This ceiling
  // allows them to request mcp later. The authorize screen still requires
  // explicit consent and defaults to the ordinary scopes outside MCP.
  const scopes = narrowScopes(requested.length ? requested : [...DEFAULT_SCOPES, "mcp"], SUPPORTED_SCOPES);
  if (!scopes.length) return invalid("No requested scope is supported");
  const name =
    typeof body.client_name === "string" && body.client_name.trim()
      ? body.client_name.trim().slice(0, 120)
      : "Unnamed client";

  const client = await registerClient({ name, redirectUris, scopes, refresh });

  return Response.json(
    {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: refresh ? ["authorization_code", "refresh_token"] : ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: client.scopes.join(" "),
    },
    { status: 201, headers: cors },
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: cors });
}
