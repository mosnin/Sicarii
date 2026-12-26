/**
 * Accounts telling Scalar that a person left an org, or that their role in it
 * changed (com.admetos.accounts.member.removed / member.role_changed), that
 * the person deleted their account (person.erased), that Scalar was
 * uninstalled or the org deleted, or that an agent was revoked; and Govern
 * telling it an agent was stopped or deleted.
 *
 * A membership Scalar mirrored from a sign-in would otherwise outlive the
 * person's place in the org: a removed person never signs in again, so the
 * team_members row, a live session and any OAuth grant they gave a client for
 * the workspace would keep working. So, in the workspace mapped to the
 * event's org (docs/admetos.md, decision 0017):
 *
 *   member.removed       the team_members row goes, their Admetos sessions
 *     there are revoked, and the OAuth grants they approved for that
 *     workspace are revoked with every token and code they issued. Admetos
 *     bearer tokens need no row: each request checks the membership this
 *     removes. Contacts, deals, activity and the workspace's API keys stay:
 *     they belong to the workspace, not to the person.
 *   member.role_changed  the existing membership takes the role a sign-in
 *     would set (mapOrgRole). It never adds anyone.
 *   person.erased        the person deleted their Admetos account. Everything
 *     member.removed does (so an erasure that arrives first still ends
 *     access), the workspace's activity they authored shows "Former member",
 *     and Scalar's copy of the person is anonymised: name, photo and email on
 *     their users row and on the identity link are cleared, and the
 *     credentials of their personal account (its API keys, the OAuth grants
 *     they gave it) are revoked. Other workspaces are left to their own
 *     events, which Accounts sends in each. The (issuer, subject) link stays,
 *     ids only, so those events still resolve; an empty email means a later
 *     sign-in with the same address is a new person. The identity link is
 *     marked erased, so the subject never signs in or speaks through a bearer
 *     token again and the users row (which reads "Former member") is never
 *     filled in again. The personal account's chats with the agent and its
 *     memory chunks (the embeddings recalled from them) are deleted; its CRM
 *     records are kept, unreachable.
 *   installation.removed (for Scalar) and organization.deleted  every Admetos
 *     session in the workspace is revoked, and the org's mapping is marked
 *     ended, so no Admetos bearer token speaks for the workspace (a later
 *     sign-in naming the org clears the mark). A deleted org also loses its
 *     team_members rows, with the OAuth grants they approved for the
 *     workspace. The workspace's records and its own API keys stay.
 *   agent.revoked, and Govern's agent.deleted and agent.status_changed to
 *     anything but active  the agent is blocked in the workspace: Admetos
 *     agent tokens are not stored, so each request checks the block. Govern
 *     reporting the agent active again lifts only a block its own status
 *     placed, never a revocation or a deletion. Changes Govern names by DID
 *     are not about Scalar.
 *
 * The person is resolved by (issuer, subject) in admetos_identities, never by
 * email. One transaction per event: the (org, event id) row is the dedupe key
 * and, with `outcome`, the audit record of what changed (ids and counts only).
 *
 * Webhooks can arrive out of order. The bus numbers each subject's events in
 * an org (`subjectseq`), and the row keeps the event's subject and number, so
 * a role change older than any event already seen about that person is
 * dropped: two role changes delivered in reverse would otherwise leave the
 * older role, which can be the wider one. Removal and erasure only ever end
 * access, so they apply whenever they arrive.
 *
 * Accounts also stamps a membership version on member.removed,
 * member.role_changed and person.erased (membership.ts): a removal or role
 * change older than one already applied, or unstamped after a stamped one, is
 * ignored, and the mark it leaves stops an older token's sign-in from putting
 * the person back. An erasure applies whatever its version.
 */

import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { lockMembership, withdrawWork, withdrawSchedules } from "../sales/authority";
import type { InboundEnvelope } from "./bus";
import { admitMembershipChange, readMembershipVersion } from "./membership";
import { mapOrgRole } from "./store";

/** ACCOUNTS_EVENT_TYPES in @admetos/contracts. */
export const ACCOUNTS_MEMBER_REMOVED = "com.admetos.accounts.member.removed";
export const ACCOUNTS_MEMBER_ROLE_CHANGED = "com.admetos.accounts.member.role_changed";
export const ACCOUNTS_PERSON_ERASED = "com.admetos.accounts.person.erased";
export const ACCOUNTS_INSTALLATION_REMOVED = "com.admetos.accounts.installation.removed";
export const ACCOUNTS_ORGANIZATION_DELETED = "com.admetos.accounts.organization.deleted";
export const ACCOUNTS_AGENT_REVOKED = "com.admetos.accounts.agent.revoked";
/**
 * ADR 0028: an operator retired a signing key that may be stolen. Published in
 * every workspace with `{kid}` alone (no `data.org`): the delivery's signature
 * against the org's subscription is what makes it trusted.
 */
export const ACCOUNTS_SIGNING_KEY_RETIRED = "com.admetos.accounts.signing_key.retired";
/** Govern's registry events about an agent. */
export const GOVERN_AGENT_STATUS_CHANGED = "com.admetos.govern.agent.status_changed";
export const GOVERN_AGENT_DELETED = "com.admetos.govern.agent.deleted";
export const MEMBER_EVENT_TYPES = [
  ACCOUNTS_MEMBER_REMOVED,
  ACCOUNTS_MEMBER_ROLE_CHANGED,
  ACCOUNTS_PERSON_ERASED,
  ACCOUNTS_INSTALLATION_REMOVED,
  ACCOUNTS_ORGANIZATION_DELETED,
  ACCOUNTS_AGENT_REVOKED,
  GOVERN_AGENT_STATUS_CHANGED,
  GOVERN_AGENT_DELETED,
] as const;

/** Scalar's id in the Admetos manifest: an uninstall of another app is not about Scalar. */
const SCALAR_APP_ID = "scalar";
const ACCOUNTS_SOURCE = "adm://accounts";
const GOVERN_SOURCE = "adm://govern";
/** An agent's id as Accounts and Govern name it. Changes named by DID are not about Scalar. */
const AGENT_ID = /^agt_[A-Za-z0-9_]{8,64}$/;

/** How the activity a removed person authored reads once they are erased. */
export const FORMER_MEMBER = "Former member";

const ROLES = ["owner", "admin", "member"] as const;
type OrgRole = (typeof ROLES)[number];

export type MemberAction =
  | { kind: "removed"; subject: string; version?: number }
  | { kind: "erased"; subject: string; version?: number }
  | { kind: "role_changed"; subject: string; role: OrgRole; version?: number }
  | { kind: "org_ended"; reason: "installation_removed" | "organization_deleted" }
  | { kind: "agent_stopped"; agentId: string; block: AgentBlockReason }
  | { kind: "agent_active"; agentId: string };

/** Why an agent is blocked. Only "govern_status" is lifted, by Govern reporting the agent active. */
export type AgentBlockReason = "revoked" | "govern_deleted" | "govern_status";

const KID = /^[A-Za-z0-9_.:-]{1,128}$/;
const SIGNING_KEY_URN = /^urn:admetos:accounts:signing_key:(.+)$/;

/**
 * The kid a signing_key.retired event retires, or null. Its payload carries
 * no `data.org`, so the org check other Accounts events get does not apply;
 * a subject naming another key is ignored.
 */
export function readRetiredKey(e: InboundEnvelope): string | null {
  if (e.type !== ACCOUNTS_SIGNING_KEY_RETIRED || e.source !== ACCOUNTS_SOURCE) return null;
  const kid = e.data.kid;
  if (typeof kid !== "string" || !KID.test(kid)) return null;
  if (e.subject !== undefined && SIGNING_KEY_URN.exec(e.subject)?.[1] !== kid) return null;
  return kid;
}

export function isMemberEvent(type: string): boolean {
  return (MEMBER_EVENT_TYPES as readonly string[]).includes(type);
}

/**
 * What a member event asks of Scalar, read by its contracts payload. A
 * payload whose `data.org` disagrees with the envelope's org is ignored
 * rather than applied to either. Null: acknowledge, do nothing.
 */
export function readMemberAction(e: InboundEnvelope): MemberAction | null {
  if (e.type === GOVERN_AGENT_STATUS_CHANGED || e.type === GOVERN_AGENT_DELETED) {
    if (e.source !== GOVERN_SOURCE && !e.source?.startsWith(`${GOVERN_SOURCE}/`)) return null;
    const agentId = typeof e.data.agentId === "string" ? e.data.agentId : (e.subject ?? "");
    if (!AGENT_ID.test(agentId)) return null;
    if (e.type === GOVERN_AGENT_DELETED) return { kind: "agent_stopped", agentId, block: "govern_deleted" };
    if (typeof e.data.status !== "string" || !e.data.status) return null;
    return e.data.status === "active" ? { kind: "agent_active", agentId } : { kind: "agent_stopped", agentId, block: "govern_status" };
  }
  if (e.data.org !== e.orgid) return null;
  if (e.type === ACCOUNTS_INSTALLATION_REMOVED || e.type === ACCOUNTS_ORGANIZATION_DELETED || e.type === ACCOUNTS_AGENT_REVOKED) {
    if (e.source !== ACCOUNTS_SOURCE) return null;
    if (e.type === ACCOUNTS_ORGANIZATION_DELETED) return { kind: "org_ended", reason: "organization_deleted" };
    if (e.type === ACCOUNTS_INSTALLATION_REMOVED) {
      return e.data.appId === SCALAR_APP_ID ? { kind: "org_ended", reason: "installation_removed" } : null;
    }
    const agentId = typeof e.data.agentId === "string" ? e.data.agentId : "";
    return AGENT_ID.test(agentId) ? { kind: "agent_stopped", agentId, block: "revoked" } : null;
  }
  const subject = typeof e.data.userId === "string" ? e.data.userId : "";
  if (!subject || subject.length > 256) return null;
  const version = readMembershipVersion(e.data.membershipVersion);
  if (e.type === ACCOUNTS_MEMBER_REMOVED) return { kind: "removed", subject, version };
  if (e.type === ACCOUNTS_PERSON_ERASED) return { kind: "erased", subject, version };
  if (e.type === ACCOUNTS_MEMBER_ROLE_CHANGED) {
    const role = (ROLES as readonly unknown[]).includes(e.data.role) ? (e.data.role as OrgRole) : null;
    return role ? { kind: "role_changed", subject, role, version } : null;
  }
  return null;
}

export type MemberResult = { status: "duplicate" | "ignored" | "applied" };

function isUniqueViolation(e: unknown): boolean {
  return Boolean(e && typeof e === "object" && (e as { code?: unknown }).code === "P2002");
}

/**
 * Apply one verified member event to the workspace mapped to its org. With no
 * workspace mapped (null), a change to a person's membership still moves the
 * membership mark, so it outranks an older sign-in that would create one.
 */
export async function applyMemberEvent(
  db: PrismaClient,
  issuer: string,
  e: InboundEnvelope,
  workspaceId: string | null,
  now: () => Date = () => new Date(),
): Promise<MemberResult> {
  const action = readMemberAction(e);
  try {
    return await db.$transaction(async (tx: Prisma.TransactionClient) => {
      if (workspaceId && action) await lockMembership(tx, workspaceId);
      const key = { orgId_eventId: { orgId: e.orgid, eventId: e.id } };
      if (await tx.admetosInboundEvent.findUnique({ where: key })) return { status: "duplicate" } as const;
      const ordered = e.subject && e.subjectseq ? { subject: e.subject, subjectSeq: e.subjectseq } : {};
      const record = (outcome: Prisma.InputJsonObject) =>
        tx.admetosInboundEvent.create({ data: { orgId: e.orgid, eventId: e.id, type: e.type, ...ordered, outcome } });

      if (!action) {
        await record({ applied: false, reason: "not_applicable" });
        return { status: "ignored" } as const;
      }
      if (action.kind === "removed" || action.kind === "role_changed" || action.kind === "erased") {
        // Before any lookup, so the mark moves even with no workspace or
        // person here yet. A change older than one already applied (or
        // unstamped after a stamped one) is ignored; an erasure applies
        // whatever its version.
        const admitted = await admitMembershipChange(tx, { issuer, orgId: e.orgid, subject: action.subject }, action.version, now());
        if (!admitted && action.kind !== "erased") {
          await record({ applied: false, reason: "stale_membership" });
          return { status: "ignored" } as const;
        }
      }
      if (workspaceId === null) {
        await record({ applied: false, reason: "no_workspace" });
        return { status: "ignored" } as const;
      }
      if (action.kind === "org_ended" || action.kind === "agent_stopped" || action.kind === "agent_active") {
        return await applyWorkspaceAction(tx, issuer, e, workspaceId, action, now(), record);
      }
      const identity = await tx.admetosIdentity.findUnique({
        where: { issuer_subject: { issuer, subject: action.subject } },
        select: { userId: true },
      });
      if (!identity) {
        await record({ applied: false, reason: "unknown_person" });
        return { status: "ignored" } as const;
      }
      const userId = identity.userId;
      const membership = { workspaceId_userId: { workspaceId, userId } };

      if (action.kind === "role_changed") {
        if (e.subject && e.subjectseq) {
          const newer = await tx.admetosInboundEvent.findFirst({
            where: { orgId: e.orgid, subject: e.subject, subjectSeq: { gte: e.subjectseq } },
            select: { id: true },
          });
          if (newer) {
            await record({ applied: false, reason: "stale", workspaceId, userId });
            return { status: "ignored" } as const;
          }
        }
        const current = await tx.teamMember.findUnique({ where: membership, select: { role: true } });
        if (!current) {
          await record({ applied: false, reason: "not_a_member", workspaceId, userId });
          return { status: "ignored" } as const;
        }
        const role = mapOrgRole(action.role);
        if (current.role === "admin" && role !== "admin") await withdrawSchedules(tx,workspaceId,userId);
        if (current.role !== role) await tx.teamMember.update({ where: membership, data: { role } });
        await record({ applied: true, workspaceId, userId, previousRole: current.role, role, changed: current.role !== role });
        return { status: "applied" } as const;
      }

      const at = now();
      const revokeGrants = async (where: Prisma.OauthGrantWhereInput, reason: string) => {
        const ids = (await tx.oauthGrant.findMany({ where: { ...where, revokedAt: null }, select: { id: true } })).map((g) => g.id);
        if (!ids.length) return 0;
        await tx.oauthGrant.updateMany({
          where: { id: { in: ids }, revokedAt: null },
          data: { revokedAt: at, revokedReason: reason },
        });
        await tx.oauthToken.updateMany({ where: { grantId: { in: ids }, revokedAt: null }, data: { revokedAt: at } });
        await tx.oauthAuthCode.updateMany({ where: { grantId: { in: ids }, consumedAt: null }, data: { consumedAt: at } });
        return ids.length;
      };
      await withdrawWork(tx, workspaceId, { person: userId });
      const removed = await tx.teamMember.deleteMany({ where: { workspaceId, userId } });
      const sessions = await tx.admetosSession.updateMany({
        where: { workspaceId, userId, revokedAt: null },
        data: { revokedAt: at },
      });
      const grants = await revokeGrants({ userId, accountId: workspaceId }, "admetos_member_removed");

      if (action.kind === "erased") {
        const relabelled = await tx.activity.updateMany({
          where: { userId: workspaceId, actorId: userId },
          data: { actorLabel: FORMER_MEMBER },
        });
        await tx.user.updateMany({
          where: { id: userId, accountType: "user" },
          data: { firstName: FORMER_MEMBER, lastName: null, imageUrl: null, email: "" },
        });
        // Marked once, by whichever org's event comes first: from then on no
        // sign-in or bearer token is accepted for the subject anywhere.
        await tx.admetosIdentity.updateMany({ where: { issuer, subject: action.subject }, data: { email: "" } });
        await tx.admetosIdentity.updateMany({ where: { issuer, subject: action.subject, erasedAt: null }, data: { erasedAt: at } });
        const personalGrants = await revokeGrants({ userId, accountId: userId }, "admetos_person_erased");
        const keys = await tx.apiKey.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: at } });
        // Their personal account's chats with the agent and what it remembered of them.
        const conversations = (await tx.conversation.findMany({ where: { userId }, select: { id: true } })).map((c) => c.id);
        if (conversations.length) {
          await tx.message.deleteMany({ where: { conversationId: { in: conversations } } });
          await tx.conversation.deleteMany({ where: { id: { in: conversations } } });
        }
        const memories = await tx.memoryChunk.deleteMany({ where: { userId } });
        await record({
          applied: true,
          workspaceId,
          userId,
          membership: removed.count > 0,
          sessions: sessions.count,
          grants,
          personalGrants,
          personalApiKeys: keys.count,
          personalConversations: conversations.length,
          personalMemories: memories.count,
          activityRelabelled: relabelled.count,
          anonymised: true,
        });
        return { status: "applied" } as const;
      }

      await record({
        applied: true,
        workspaceId,
        userId,
        reason: e.data.reason === "removed" || e.data.reason === "left" ? e.data.reason : null,
        membership: removed.count > 0,
        sessions: sessions.count,
        grants,
      });
      return { status: "applied" } as const;
    });
  } catch (err) {
    // A concurrent delivery of the same event won the race.
    if (isUniqueViolation(err)) return { status: "duplicate" };
    throw err;
  }
}

type RecordOutcome = (outcome: Prisma.InputJsonObject) => Promise<unknown>;

/**
 * The workspace-wide events: an uninstall or a deleted org, and an agent
 * Accounts revoked or Govern stopped, deleted or reactivated.
 */
async function applyWorkspaceAction(
  tx: Prisma.TransactionClient,
  issuer: string,
  e: InboundEnvelope,
  workspaceId: string,
  action: Extract<MemberAction, { kind: "org_ended" | "agent_stopped" | "agent_active" }>,
  at: Date,
  record: RecordOutcome,
): Promise<MemberResult> {
  if (action.kind === "org_ended") {
    await tx.admetosWorkspace.updateMany({
      where: { issuer, orgId: e.orgid, workspaceId, endedAt: null },
      data: { endedAt: at },
    });
    const sessions = await tx.admetosSession.updateMany({
      where: { workspaceId, revokedAt: null },
      data: { revokedAt: at },
    });
    await withdrawWork(tx, workspaceId, "workspace");
    let memberships = 0;
    let grants = 0;
    if (action.reason === "organization_deleted") {
      const members = (await tx.teamMember.findMany({ where: { workspaceId }, select: { userId: true } })).map((m) => m.userId);
      memberships = (await tx.teamMember.deleteMany({ where: { workspaceId } })).count;
      if (members.length) {
        const ids = (
          await tx.oauthGrant.findMany({
            where: { accountId: workspaceId, userId: { in: members }, revokedAt: null },
            select: { id: true },
          })
        ).map((g) => g.id);
        if (ids.length) {
          await tx.oauthGrant.updateMany({
            where: { id: { in: ids }, revokedAt: null },
            data: { revokedAt: at, revokedReason: "admetos_organization_deleted" },
          });
          await tx.oauthToken.updateMany({ where: { grantId: { in: ids }, revokedAt: null }, data: { revokedAt: at } });
          await tx.oauthAuthCode.updateMany({ where: { grantId: { in: ids }, consumedAt: null }, data: { consumedAt: at } });
        }
        grants = ids.length;
      }
    }
    await record({ applied: true, workspaceId, reason: action.reason, sessions: sessions.count, memberships, grants });
    return { status: "applied" };
  }

  // A delayed "active" event cannot undo a more recent stop. Explicit
  // revocations and deletions take precedence over every status change.
  if (e.type === GOVERN_AGENT_STATUS_CHANGED && e.subject) {
    const latest = await tx.admetosInboundEvent.findFirst({
      where: { orgId: e.orgid, subject: e.subject, type: e.type, subjectSeq: { gte: e.subjectseq ?? 1 } },
      select: { id: true },
    });
    if (latest) {
      await record({ applied: false, reason: "stale_agent_status", workspaceId });
      return { status: "ignored" };
    }
  }
  const key = { workspaceId_agentId: { workspaceId, agentId: action.agentId } };
  const block = await tx.admetosAgentBlock.findUnique({ where: key, select: { reason: true } });
  if (action.kind === "agent_active") {
    // Govern vouching for the agent again lifts only the block Govern's status placed.
    if (block?.reason !== "govern_status") {
      await record({ applied: false, reason: block ? "blocked" : "not_blocked", workspaceId, agentId: action.agentId });
      return { status: "ignored" };
    }
    await tx.admetosAgentBlock.deleteMany({ where: { workspaceId, agentId: action.agentId } });
    await record({ applied: true, workspaceId, agentId: action.agentId, block: null });
    return { status: "applied" };
  }
  if (!block) {
    await tx.admetosAgentBlock.create({ data: { workspaceId, agentId: action.agentId, reason: action.block } });
  } else if (block.reason === "govern_status" && action.block !== "govern_status") {
    // A revocation or deletion outranks a stop, so a later "active" cannot lift it.
    await tx.admetosAgentBlock.update({ where: key, data: { reason: action.block } });
  } else {
    await record({ applied: false, reason: "blocked", workspaceId, agentId: action.agentId });
    return { status: "ignored" };
  }
  await withdrawWork(tx, workspaceId, { agent: action.agentId });
  await record({ applied: true, workspaceId, agentId: action.agentId, block: action.block });
  return { status: "applied" };
}
