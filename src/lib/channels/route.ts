// One wrapper for the channels REST routes: a signed-in human session
// (getAuthContext), a per-user rate limit with the exact Retry-After,
// zod parsing, and OpError -> status. Keeps every route file to its own logic.

import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext, type AuthContext, type DbUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";

export async function humanRoute(
  label: string,
  rate: { bucket: string; limit: number; admin?: boolean },
  fn: (user: DbUser, ctx: AuthContext) => Promise<unknown>,
): Promise<Response> {
  try {
    const ctx = await getAuthContext();
    const { account: user, workspaceRole } = ctx;
    if (rate.admin && workspaceRole !== "admin") throw new OpError("Workspace admin required.", 403);
    const r = await checkRateLimit(`${rate.bucket}:${user.id}`, rate.limit, 60_000);
    if (!r.success) return refusal(r, { message: "Too many requests" });
    const out = await fn(user, ctx);
    return out instanceof Response ? out : NextResponse.json(out);
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    if (e instanceof z.ZodError)
      return NextResponse.json({ error: "Invalid request", details: e.flatten() }, { status: 400 });
    console.error(label, e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}

/** Parse a JSON body with a schema; throws ZodError (400) on a bad body. */
export async function body<T extends z.ZodTypeAny>(req: Request, schema: T): Promise<z.infer<T>> {
  const json = await req.json().catch(() => null);
  return schema.parse(json ?? {});
}

export function query(req: Request): URLSearchParams {
  return new URL(req.url).searchParams;
}

export function intParam(v: string | null): number | undefined {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
