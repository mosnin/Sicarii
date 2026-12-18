/**
 * Admetos access tokens as bearers on Scalar's MCP endpoint and agent API, so
 * the AI client a member connected through the Admetos MCP gateway acts as
 * that member, and an agent Govern verified acts in its own name, in the one
 * workspace the token's org stands for.
 *
 * Verified offline against the issuer's JWKS (discovery and keys cached, see
 * ./tokens.ts): ES256, `iss`, `aud` Scalar's app audience
 * (`urn:admetos:app:scalar`), header `typ: at+jwt`, `exp` with 30 seconds of
 * clock tolerance, an `iat`, and a lifetime of at most five minutes (what the
 * gateway's exchange and an agent token both mint). Refused by name: the
 * gateway's own audience, a machine token (`org.role` app), a delegated token
 * (`act`), and anything shaped like neither a person nor an agent.
 *
 * Mapping never provisions. A person must already have signed in to Scalar
 * with Admetos (their subject is linked), the org must already be a workspace,
 * and they must be a member of it. An agent needs only the mapped workspace.
 *
 * What the caller may do is the lesser of two answers: their Scalar role, and
 * the scopes the token carries (the installation's grant, narrowed by the
 * person or the agent's declared scopes). Reads need `context:read` or
 * `context:write`; anything that writes or spends needs `context:write`.
 */

import { decodeJwt, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { PrismaClient } from "@/generated/prisma/client";
import { z } from "zod";

import { membershipChangeApplies, membershipMark } from "./membership";
import { AdmetosError, OrgClaim, discover, remoteJwks } from "./tokens";

/** The gateway's audience (MCP_AUDIENCE in @admetos/contracts). No app accepts it. */
export const MCP_GATEWAY_AUDIENCE = "urn:admetos:mcp";
/** Longest lifetime accepted: the gateway's exchanged tokens and agent tokens (300 s). */
export const MAX_TOKEN_LIFETIME_SECONDS = 300;
const CLOCK_TOLERANCE_SECONDS = 30;
/** AGENT_SUBJECT_PREFIX in @admetos/contracts. */
export const AGENT_SUBJECT_PREFIX = "agent:";

export const READ_SCOPE = "context:read";
export const WRITE_SCOPE = "context:write";

/** A compact JWS. Scalar's own credentials (`scl_`, `sat_`, legacy OAuth) never are. */
export function looksLikeJwt(token: string): boolean {
  return /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);
}

const AgentClaim = z.object({
  id: z.string().regex(/^agt_[A-Za-z0-9_]{8,64}$/),
  name: z.string().min(1).max(200),
});

export type VerifiedBearer =
  | { kind: "person"; subject: string; org: OrgClaim; scopes: string[] }
  | { kind: "agent"; agentId: string; agentName: string; orgId: string; scopes: string[] };

function scopesOf(payload: JWTPayload): string[] {
  return typeof payload.scope === "string" ? payload.scope.split(/\s+/).filter(Boolean) : [];
}

/** Verify an Admetos access token for Scalar. Throws AdmetosError with a reason code; never logs token contents. */
export async function verifyAdmetosBearer(
  token: string,
  o: { jwks: JWTVerifyGetKey; issuer: string; audience: string },
): Promise<VerifiedBearer> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, o.jwks, {
      issuer: o.issuer,
      audience: o.audience,
      algorithms: ["ES256"],
      typ: "at+jwt",
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ["exp", "iat", "sub"],
    }));
  } catch {
    throw new AdmetosError("invalid_token");
  }
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (aud.includes(MCP_GATEWAY_AUDIENCE)) throw new AdmetosError("gateway_token");
  if (typeof payload.exp !== "number" || typeof payload.iat !== "number" || payload.exp - payload.iat > MAX_TOKEN_LIFETIME_SECONDS) {
    throw new AdmetosError("lifetime_out_of_bounds");
  }
  if ("act" in payload) throw new AdmetosError("delegated_token");
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  const org = payload.org as { role?: unknown; id?: unknown } | undefined;

  if (sub.startsWith(AGENT_SUBJECT_PREFIX) || org?.role === "agent" || "agent" in payload) {
    // ADR 0011 agent token: sub agent:<id>, org.role agent, the agent claim, one audience, no session.
    const agent = AgentClaim.safeParse(payload.agent);
    if (!agent.success || sub !== `${AGENT_SUBJECT_PREFIX}${agent.data.id}`) throw new AdmetosError("agent_invalid");
    if (org?.role !== "agent" || typeof org.id !== "string" || !org.id) throw new AdmetosError("agent_invalid");
    if (aud.length !== 1 || "sid" in payload) throw new AdmetosError("agent_invalid");
    return { kind: "agent", agentId: agent.data.id, agentName: agent.data.name, orgId: org.id, scopes: scopesOf(payload) };
  }

  // A person: owner, admin or member. The machine role (`app`) fails the schema.
  const person = OrgClaim.safeParse(payload.org);
  if (!sub || !person.success) throw new AdmetosError("not_a_person");
  return { kind: "person", subject: sub.slice(0, 256), org: person.data, scopes: scopesOf(payload) };
}

export interface BearerPrincipal {
  /** The account every query scopes to: the workspace users row. */
  accountId: string;
  /** "admin" | "member" for a person; "agent" for an agent. */
  role: "admin" | "member" | "agent";
  scopes: string[];
  /** Who did it, for Activity attribution. */
  actorId: string;
  actorLabel: string;
  /** The human users row, for a person. */
  personId?: string;
}

export type BearerOutcome =
  | { ok: true; principal: BearerPrincipal }
  | { ok: false; status: 401 | 403; reason: string };

type Db = Pick<PrismaClient, "admetosIdentity" | "admetosWorkspace" | "admetosAgentBlock" | "admetosMembershipMark" | "admetosRetiredKey" | "teamMember" | "user">;

/** Map a verified token to the member or agent it speaks for. Never provisions anything. */
export async function principalFor(db: Db, issuer: string, verified: VerifiedBearer): Promise<BearerOutcome> {
  const orgId = verified.kind === "person" ? verified.org.id : verified.orgId;
  const workspace = await db.admetosWorkspace.findUnique({
    where: { issuer_orgId: { issuer, orgId } },
    select: { workspaceId: true, endedAt: true },
  });
  if (!workspace) return { ok: false, status: 403, reason: "unknown_workspace" };
  // Scalar uninstalled from the org, or the org deleted.
  if (workspace.endedAt) return { ok: false, status: 403, reason: "workspace_ended" };

  if (verified.kind === "agent") {
    // Revoked by Accounts, or stopped or deleted by Govern.
    const blocked = await db.admetosAgentBlock.findUnique({
      where: { workspaceId_agentId: { workspaceId: workspace.workspaceId, agentId: verified.agentId } },
      select: { reason: true },
    });
    if (blocked) return { ok: false, status: 403, reason: "agent_blocked" };
    return {
      ok: true,
      principal: {
        accountId: workspace.workspaceId,
        role: "agent",
        scopes: verified.scopes,
        actorId: `admetos:${verified.agentId}`,
        actorLabel: verified.agentName,
      },
    };
  }

  const identity = await db.admetosIdentity.findUnique({
    where: { issuer_subject: { issuer, subject: verified.subject } },
    select: { userId: true, erasedAt: true },
  });
  // An erased person is no one here, whatever membership is still mirrored.
  if (!identity || identity.erasedAt) return { ok: false, status: 403, reason: "unknown_person" };
  const membership = await db.teamMember.findUnique({
    where: { workspaceId_userId: { workspaceId: workspace.workspaceId, userId: identity.userId } },
    select: { role: true },
  });
  if (!membership) return { ok: false, status: 403, reason: "not_a_member" };
  // Minted before a membership change Scalar already applied (or unstamped
  // after a stamped one). Read only: a token never moves the mark.
  const mark = await membershipMark(db, { issuer, orgId, subject: verified.subject });
  if (!membershipChangeApplies(mark, verified.org.membershipVersion)) return { ok: false, status: 403, reason: "stale_membership" };
  const person = await db.user.findUnique({
    where: { id: identity.userId },
    select: { firstName: true, lastName: true, email: true },
  });
  // The lesser of Scalar's role and the token's: an admin here demoted at Admetos is a member now.
  const tokenRole = verified.org.role === "member" ? "member" : "admin";
  const role = membership.role === "admin" && tokenRole === "admin" ? "admin" : "member";
  const label = [person?.firstName, person?.lastName].filter(Boolean).join(" ") || person?.email || "Admetos member";
  return {
    ok: true,
    principal: {
      accountId: workspace.workspaceId,
      role,
      scopes: verified.scopes,
      actorId: identity.userId,
      actorLabel: label,
      personId: identity.userId,
    },
  };
}

/** Whether a principal may call something that only reads, or something that writes or spends. */
export function mayCall(principal: Pick<BearerPrincipal, "scopes">, mode: "read" | "write"): boolean {
  if (principal.scopes.includes(WRITE_SCOPE)) return true;
  return mode === "read" && principal.scopes.includes(READ_SCOPE);
}

type KeysFor = (issuer: string, db: Db) => Promise<JWTVerifyGetKey>;
const issuerKeys: KeysFor = async (issuer, db) => remoteJwks((await discover(issuer)).jwks_uri, db);
let keysFor: KeysFor = issuerKeys;
/** Tests: verify against a local key set without a discovery round trip. */
export function setBearerKeys(f: KeysFor | null) {
  keysFor = f ?? issuerKeys;
}

/**
 * The whole path for a bearer string: null when it is not an Admetos token at
 * all (so the caller tries Scalar's own credentials), else the outcome.
 */
export async function resolveAdmetosBearer(
  db: Db,
  cfg: { issuer: string; audience: string } | null,
  token: string,
): Promise<BearerOutcome | null> {
  if (!cfg || !looksLikeJwt(token)) return null;
  // Only tokens this issuer minted are ours to judge; anything else falls through.
  let iss: unknown;
  try {
    iss = decodeJwt(token).iss;
  } catch {
    return null;
  }
  if (iss !== cfg.issuer) return null;
  let verified: VerifiedBearer;
  try {
    verified = await verifyAdmetosBearer(token, { jwks: await keysFor(cfg.issuer, db), issuer: cfg.issuer, audience: cfg.audience });
  } catch (e) {
    return { ok: false, status: 401, reason: e instanceof AdmetosError ? e.reason : "issuer_unavailable" };
  }
  // Every call an Admetos token can make here reads or writes the workspace, so
  // a token granting neither context scope is refused at the door, not per tool.
  if (!mayCall(verified, "read")) return { ok: false, status: 403, reason: "insufficient_scope" };
  return principalFor(db, cfg.issuer, verified);
}
