// One wrapper for the send engine's REST routes: a signed-in human session
// (never an agent key), a per-user rate limit, zod parsing, and OpError ->
// HTTP status. Approving, sending, resuming and autopilot live only behind it.

import { NextResponse } from "next/server";
import type { z } from "zod";
import { getAuthContext, type AuthContext } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";

export interface HumanCtx {
  /** The tenant account every query scopes to (workspace in team context). */
  userId: string;
  /** The human who clicked: recorded as approvedBy. */
  actorId: string;
  admin: boolean;
}

export function adminRoute(
  where: string,
  bucket: string,
  limit: number,
  fn: (ctx: HumanCtx, auth: AuthContext) => Promise<unknown>,
): Promise<Response> {
  return humanRoute(where, bucket, limit, fn, true);
}

export async function humanRoute(
  where: string,
  bucket: string,
  limit: number,
  fn: (ctx: HumanCtx, auth: AuthContext) => Promise<unknown>,
  requireAdmin = false,
): Promise<Response> {
  try {
    const ctx = await getAuthContext();
    if (requireAdmin && ctx.workspaceRole !== "admin") throw new OpError("Workspace admin required.", 403);
    // Concurrent viewers should not exhaust one another's read allowance.
    // Send and billing mutations keep their shared workspace limit.
    const personal = bucket === "outcome-options" || bucket === "activity-read" || bucket === "outcome-read" || bucket === "sales-read" || bucket === "wallet-read" || bucket === "sales-submit" || bucket === "crm-read" || bucket === "crm-edit";
    const subject = personal ? ctx.account.id + ":" + ctx.actor.id : ctx.account.id;
    const rate = await checkRateLimit(`outreach-${bucket}:${subject}`, limit, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const out = await fn(
      { userId: ctx.account.id, actorId: ctx.actor.id, admin: ctx.workspaceRole === "admin" },
      ctx,
    );
    return out instanceof Response ? out : NextResponse.json(out);
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(where, "request failed");
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}

/** Parse a JSON body with a schema, or throw a 400 OpError. */
export async function parseBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new OpError(
      `Invalid request${first ? `: ${first.path.join(".") || "body"} ${first.message}` : ""}`,
      400,
    );
  }
  return parsed.data;
}
