// Shared plumbing for the /api/prospecting routes: human session, rate limit,
// OpError to HTTP status. Every route is a signed-in human session
// (getAuthenticatedUser); agents use the MCP tools instead.

import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";

export async function prospectingRoute(
  label: string,
  bucket: string,
  limit: number,
  fn: (userId: string) => Promise<Response | unknown>,
): Promise<Response> {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`prospecting:${bucket}:${user.id}`, limit, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const out = await fn(user.id);
    return out instanceof Response ? out : NextResponse.json(out);
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(label, e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}

export function badRequest(details: unknown, message = "Invalid request"): NextResponse {
  return NextResponse.json({ error: message, details }, { status: 400 });
}
