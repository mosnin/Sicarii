// Shared plumbing for the outreach writing REST routes (campaigns, offer,
// train, playbooks): human session, a per-route rate limit, JSON body parsing
// with zod, and OpError to HTTP status. Every route here is a human-session
// route (getAuthenticatedUser), never reachable with an agent key.

import { NextResponse } from "next/server";
import type { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";

type Handler = (userId: string) => Promise<unknown>;

export async function humanRoute(label: string, bucket: string, limit: number, fn: Handler): Promise<Response> {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`${bucket}:${user.id}`, limit, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const out = await fn(user.id);
    return out instanceof Response ? out : NextResponse.json(out);
  } catch (e) {
    if (e instanceof NextResponse || e instanceof Response) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(label, e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}

/** Parse a JSON body with a zod schema, or throw a 400 OpError. */
export async function parseBody<T extends z.ZodTypeAny>(req: Request, schema: T): Promise<z.infer<T>> {
  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new OpError(issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request", 400);
  }
  return parsed.data;
}
