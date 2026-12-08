/**
 * Accounts telling Scalar that a person left an org, or that their role in it
 * changed (com.admetos.accounts.member.removed / member.role_changed).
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
 *     sign-in with the same address is a new person. The personal account's
 *     own records are kept, unreachable.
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
 */

import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import type { InboundEnvelope } from "./bus";
import { mapOrgRole } from "./store";

/** ACCOUNTS_EVENT_TYPES in @admetos/contracts. */
export const ACCOUNTS_MEMBER_REMOVED = "com.admetos.accounts.member.removed";
export const ACCOUNTS_MEMBER_ROLE_CHANGED = "com.admetos.accounts.member.role_changed";
export const ACCOUNTS_PERSON_ERASED = "com.admetos.accounts.person.erased";
export const MEMBER_EVENT_TYPES = [ACCOUNTS_MEMBER_REMOVED, ACCOUNTS_MEMBER_ROLE_CHANGED, ACCOUNTS_PERSON_ERASED] as const;

/** How the activity a removed person authored reads once they are erased. */
export const FORMER_MEMBER = "Former member";

const ROLES = ["owner", "admin", "member"] as const;
type OrgRole = (typeof ROLES)[number];

export type MemberAction =
  | { kind: "removed"; subject: string }
  | { kind: "erased"; subject: string }
  | { kind: "role_changed"; subject: string; role: OrgRole };

export function isMemberEvent(type: string): boolean {
  return (MEMBER_EVENT_TYPES as readonly string[]).includes(type);
}

/**
 * What a member event asks of Scalar, read by its contracts payload. A
 * payload whose `data.org` disagrees with the envelope's org is ignored
 * rather than applied to either. Null: acknowledge, do nothing.
 */
export function readMemberAction(e: InboundEnvelope): MemberAction | null {
  if (e.data.org !== e.orgid) return null;
  const subject = typeof e.data.userId === "string" ? e.data.userId : "";
  if (!subject || subject.length > 256) return null;
  if (e.type === ACCOUNTS_MEMBER_REMOVED) return { kind: "removed", subject };
  if (e.type === ACCOUNTS_PERSON_ERASED) return { kind: "erased", subject };
  if (e.type === ACCOUNTS_MEMBER_ROLE_CHANGED) {
    const role = (ROLES as readonly unknown[]).includes(e.data.role) ? (e.data.role as OrgRole) : null;
    return role ? { kind: "role_changed", subject, role } : null;
  }
  return null;
}

export type MemberResult = { status: "duplicate" | "ignored" | "applied" };

function isUniqueViolation(e: unknown): boolean {
  return Boolean(e && typeof e === "object" && (e as { code?: unknown }).code === "P2002");
}

/** Apply one verified member event to the workspace mapped to its org. */
export async function applyMemberEvent(
  db: PrismaClient,
  issuer: string,
  e: InboundEnvelope,
  workspaceId: string,
  now: () => Date = () => new Date(),
): Promise<MemberResult> {
  const action = readMemberAction(e);
  try {
    return await db.$transaction(async (tx: Prisma.TransactionClient) => {
      const key = { orgId_eventId: { orgId: e.orgid, eventId: e.id } };
      if (await tx.admetosInboundEvent.findUnique({ where: key })) return { status: "duplicate" } as const;
      const ordered = e.subject && e.subjectseq ? { subject: e.subject, subjectSeq: e.subjectseq } : {};
      const record = (outcome: Prisma.InputJsonObject) =>
        tx.admetosInboundEvent.create({ data: { orgId: e.orgid, eventId: e.id, type: e.type, ...ordered, outcome } });

      if (!action) {
        await record({ applied: false, reason: "not_applicable" });
        return { status: "ignored" } as const;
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
          data: { firstName: null, lastName: null, imageUrl: null, email: "" },
        });
        await tx.admetosIdentity.updateMany({ where: { issuer, subject: action.subject }, data: { email: "" } });
        const personalGrants = await revokeGrants({ userId, accountId: userId }, "admetos_person_erased");
        const keys = await tx.apiKey.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: at } });
        await record({
          applied: true,
          workspaceId,
          userId,
          membership: removed.count > 0,
          sessions: sessions.count,
          grants,
          personalGrants,
          personalApiKeys: keys.count,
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
