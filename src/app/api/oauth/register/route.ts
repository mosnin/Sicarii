import { bodyTooLarge, cappedRequest, checkRateLimit, clientAddress, OAUTH_BODY_CAP, refusal } from "@/lib/rate-limit";
import { signClientId } from "@/lib/oauth";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};


// OAuth 2.0 Dynamic Client Registration (RFC 7591). We register PKCE public
// clients statelessly: the client_id is opaque and PKCE secures the exchange,
// so no client table is needed. Echoes back the client's metadata.
export async function POST(original: Request) {
  // Public, unauthenticated DCR endpoint - cap registrations per address so it
  // can't be used to spam client registrations. Same budget as /oauth/register.
  const limited = await checkRateLimit(`oauth-register:${clientAddress(original)}`, 20, 60 * 60_000);
  if (!limited.success) return refusal(limited, { headers: cors, description: "Too many client registrations from this address" });
  const req = await cappedRequest(original, OAUTH_BODY_CAP);
  if (!req) return bodyTooLarge(cors);

  const body = (await req.json().catch(() => ({}))) as {
    redirect_uris?: string[];
    client_name?: string;
    grant_types?: string[];
    response_types?: string[];
    token_endpoint_auth_method?: string;
    scope?: string;
  };

  // The client_id is a SIGNED token embedding the registered redirect_uris, so
  // /authorize can verify a redirect_uri belongs to this client before ever
  // redirecting to it (no client table needed).
  const redirectUris = Array.isArray(body.redirect_uris)
    ? body.redirect_uris.filter((u): u is string => typeof u === "string").slice(0, 10)
    : [];
  const clientId = await signClientId(redirectUris);

  return Response.json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      token_endpoint_auth_method: "none",
      grant_types: body.grant_types ?? ["authorization_code", "refresh_token"],
      response_types: body.response_types ?? ["code"],
      redirect_uris: redirectUris,
      client_name: body.client_name,
      scope: body.scope ?? "mcp",
    },
    { status: 201, headers: cors }
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: cors });
}
