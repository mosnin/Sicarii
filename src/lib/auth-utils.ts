import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import type { User } from "@/generated/prisma/client";
import { authenticateApiKey, bearerFromRequest } from "@/lib/api-auth";
import { isAdmetosEnabled } from "@/lib/admetos/config";
import { currentAdmetosSession } from "@/lib/admetos/server";
import { admetosConfig } from "@/lib/admetos/config";
import { mayCall, resolveAdmetosBearer } from "@/lib/admetos/bearer";

export type DbUser = User;

/** The full auth context: the ACCOUNT queries scope to (personal row, or the
 *  workspace row when an Admetos org is the active context) plus the human ACTOR
 *  (always the personal row). account.id === actor.id in personal context. */
export interface AuthContext {
  account: DbUser;
  actor: DbUser;
  /** Our role string in the active workspace ("admin" | "member"), or null in
   *  personal context. */
  workspaceRole: string | null;
}

function unauthorized(): NextResponse {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

/**
 * Sign in with Admetos (docs/admetos.md): the session cookie names a live
 * admetos_sessions row, which names the human and the one workspace (the
 * Admetos org) the sign-in was scoped to. The role is the membership row the
 * sign-in wrote from the token.
 */
async function admetosAuthContext(): Promise<AuthContext> {
  const session = await currentAdmetosSession();
  if (!session) throw unauthorized();
  const [actor, account, membership] = await Promise.all([
    prisma.user.findUnique({ where: { id: session.userId } }),
    prisma.user.findUnique({ where: { id: session.workspaceId } }),
    prisma.teamMember.findUnique({
      where: { workspaceId_userId: { workspaceId: session.workspaceId, userId: session.userId } },
    }),
  ]);
  if (!actor || !account || !membership) throw unauthorized();
  return {
    account,
    actor,
    workspaceRole: membership.role === "admin" ? "admin" : "member",
  };
}

/** Admetos is the sole human sign-in. Missing configuration never opens a fallback. */
export async function getAuthContext(): Promise<AuthContext> {
  if (!isAdmetosEnabled()) throw unauthorized();
  return admetosAuthContext();
}

/** getAuthContext, with "signed out" as null instead of a thrown 401. */
export async function getAuthContextOrNull(): Promise<AuthContext | null> {
  try {
    return await getAuthContext();
  } catch (e) {
    if (e instanceof Response && e.status === 401) return null;
    throw e;
  }
}

/**
 * Get the authenticated DB account the request should scope to: the personal
 * row, or the workspace row when a team is the active Clerk context. Existing
 * call sites keep working unchanged - in team context they transparently
 * operate on the shared workspace data. Throws a NextResponse 401 when there
 * is no signed-in session.
 */
export async function getAuthenticatedUser(): Promise<DbUser> {
  const ctx = await getAuthContext();
  return ctx.account;
}

/**
 * Resolve the user behind a request from either a connected agent (Authorization:
 * Bearer scl_... API key) or a signed-in human (getAuthContext), or null when
 * neither identifies a user. Used by endpoints that both agents and people call,
 * like the x402 payment routes. The API key is tried first so agent traffic never
 * depends on a browser session. A workspace-minted key resolves to the workspace
 * account, so team agents pay into and spend from the pooled team meter.
 *
 * An Admetos access token works too (docs/admetos.md): its workspace pays,
 * when the token grants context:write and, for a person, they are a workspace
 * admin (these routes only buy; buying is an admin's call in the app too).
 */
export async function resolveRequestUser(req: Request): Promise<DbUser | null> {
  const token = bearerFromRequest(req);
  if (token) {
    const byKey = await authenticateApiKey(token);
    if (byKey) return byKey;
    const admetos = await resolveAdmetosBearer(prisma, admetosConfig(), token);
    if (admetos) {
      if (!admetos.ok) return null;
      const p = admetos.principal;
      if (!mayCall(p, "write") || p.role === "member") return null;
      return prisma.user.findUnique({ where: { id: p.accountId } });
    }
  }
  try {
    return await getAuthenticatedUser();
  } catch {
    return null;
  }
}
