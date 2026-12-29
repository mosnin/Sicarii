import { observed } from "@/lib/admetos/observability";
import {
  bodyTooLarge,
  cappedRequest,
  checkRateLimit,
  clientAddress,
  OAUTH_BODY_CAP,
  refusal,
} from "@/lib/rate-limit";
import { revokeByPresentedToken } from "@/lib/oauth-server";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
};

/**
 * Token revocation (RFC 7009). Takes client_id and token as
 * application/x-www-form-urlencoded, revokes the token and everything issued
 * alongside it, and answers 200 with an empty body whether or not the token
 * existed. An unknown token must never become an oracle, and a disconnect must
 * never fail because it already happened.
 */
export async function POST(req: Request) {
  return observed("scalar.oauth.revoke", () => handle(req), req.headers.get("traceparent"), 2);
}

async function handle(original: Request) {
  const ok = new Response(null, { status: 200, headers: cors });

  const limited = await checkRateLimit(`oauth-revoke:${clientAddress(original)}`, 120, 60_000);
  if (!limited.success) return refusal(limited, { headers: cors });
  const req = await cappedRequest(original, OAUTH_BODY_CAP);
  if (!req) return bodyTooLarge(cors);

  let form: URLSearchParams;
  try {
    const fd = await req.formData();
    form = new URLSearchParams();
    for (const [key, value] of fd.entries()) form.set(key, String(value));
  } catch {
    return ok;
  }

  const token = form.get("token");
  if (!token) return ok;
  await revokeByPresentedToken(token, form.get("client_id"));
  return ok;
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: cors });
}
