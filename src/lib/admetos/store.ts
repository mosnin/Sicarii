import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { withdrawSchedules } from "../sales/authority";
import { admitMembershipChange } from "./membership";
import { AdmetosError, type LogoutTarget, type OrgClaim } from "./tokens";

/**
 * Everything the Admetos relying party writes, against a Prisma client passed
 * in (the app singleton in production, an in-memory fake in tests). New tables
 * only (admetos_*); the users and team_members rows it writes are the same
 * shapes Clerk provisioning writes, so every userId-scoped query, the credit
 * meter, API keys and OAuth work unchanged.
 *
 * Identity. An Admetos account is keyed by (issuer, subject), never by email.
 * On a subject's FIRST sign-in, and only then, it is linked to the existing
 * Scalar user with the same email when the ID token says
 * `email_verified: true` and exactly one human row has that email. A user
 * already linked to a different subject is refused, never re-linked. Every
 * later sign-in resolves by subject alone, so an email change at Admetos
 * neither moves nor breaks the link.
 *
 * Pre-registration. users.email is copied from Clerk without checking that
 * Clerk verified it, so a Scalar account may have been registered under
 * someone else's address. Three rules keep that registrant out of the account
 * the mailbox owner claims: with Admetos on, Clerk sessions are not accepted at
 * all (src/lib/auth-utils.ts); and unless Clerk confirms the address was
 * verified on that Clerk user, linking revokes the account's API keys and
 * OAuth grants, the credentials a registrant could otherwise carry across.
 *
 * Tenancy. The token's org (exactly one per token) is a team workspace: a
 * workspace users row (accountType "workspace") mapped by (issuer, org id) in
 * admetos_workspaces. Its name and the member's role follow the token on every
 * sign-in, so a demotion at Admetos is a demotion here.
 */

export const ACCOUNT_LINKED_ELSEWHERE = "account_linked_elsewhere";
export const EMAIL_UNVERIFIED = "email_unverified";
export const EMAIL_AMBIGUOUS = "email_ambiguous";
/** person.erased arrived for this subject: it never signs in, or fills its users row in, again. */
export const ACCOUNT_ERASED = "account_erased";
/** The token was minted before a membership change Scalar already applied (membership.ts): sign in again. */
export const MEMBERSHIP_STALE = "membership_stale";

export interface AdmetosSignIn {
  /** The configured issuer; the tokens were verified against it. */
  issuer: string;
  subject: string;
  /** Lowercased. */
  email: string;
  emailVerified: boolean;
  name: string | null;
  sid: string | null;
  org: OrgClaim;
  expiresAt: Date;
}

export interface AdmetosSignInResult {
  userId: string;
  workspaceId: string;
  sessionId: string;
}

export interface ActiveSession {
  userId: string;
  workspaceId: string;
}

export interface AdmetosStore {
  signIn(input: AdmetosSignIn): Promise<AdmetosSignInResult>;
  /**
   * Back-channel logout, atomically: record the token's jti and revoke the
   * matching sessions (by sid, by sub, or both). Returns how many were
   * revoked, or null when the jti was already used (a replay changes nothing).
   */
  logout(input: { issuer: string } & LogoutTarget): Promise<number | null>;
  /** The session's people when it is unrevoked, unexpired and belongs to userId. */
  activeSession(sessionId: string, userId: string): Promise<ActiveSession | null>;
  revokeSession(sessionId: string): Promise<void>;
}

/**
 * Did the existing account's own sign-in already prove this mailbox? For a
 * Clerk-provisioned row: Clerk reports the address as verified on that Clerk
 * user. Anything else, including an error, is false.
 */
export type LocalEmailCheck = (user: { id: string; clerkId: string; email: string }) => Promise<boolean>;

/** Admetos owner and admin are Scalar workspace admins; member stays member. Never widened. */
export function mapOrgRole(role: OrgClaim["role"]): "admin" | "member" {
  return role === "member" ? "member" : "admin";
}

/** users.clerkId is required and unique; Admetos-provisioned rows get a value no Clerk id can take. */
export function admetosClerkId(): string {
  return `admetos:${randomUUID()}`;
}

function splitName(name: string | null): { firstName?: string; lastName?: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") || undefined };
}

function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === "P2002";
}

type Tx = Prisma.TransactionClient;

interface LinkPlan {
  userId: string;
  revokeCredentials: boolean;
}

export function prismaAdmetosStore(
  db: PrismaClient,
  opts: { clock?: () => Date; emailVerifiedLocally?: LocalEmailCheck } = {},
): AdmetosStore {
  const clock = opts.clock ?? (() => new Date());
  const emailVerifiedLocally: LocalEmailCheck = opts.emailVerifiedLocally ?? (async () => false);

  /**
   * Before the transaction (it may call Clerk): on a subject's first sign-in,
   * the existing human row to link, or null to create one.
   */
  async function planLink(input: AdmetosSignIn): Promise<LinkPlan | null> {
    const identity = await db.admetosIdentity.findUnique({
      where: { issuer_subject: { issuer: input.issuer, subject: input.subject } },
      select: { userId: true, erasedAt: true },
    });
    if (identity?.erasedAt) throw new AdmetosError(ACCOUNT_ERASED);
    if (identity) return null;
    // Scalar links by email, so only an address the issuer verified is accepted.
    if (!input.emailVerified) throw new AdmetosError(EMAIL_UNVERIFIED);
    const candidates = await db.user.findMany({
      where: { accountType: "user", email: { equals: input.email, mode: "insensitive" } },
      select: { id: true, clerkId: true, email: true },
      take: 2,
    });
    if (candidates.length > 1) throw new AdmetosError(EMAIL_AMBIGUOUS);
    const existing = candidates[0];
    if (!existing) return null;
    const linked = await db.admetosIdentity.findFirst({
      where: { userId: existing.id, issuer: input.issuer },
      select: { id: true },
    });
    if (linked) throw new AdmetosError(ACCOUNT_LINKED_ELSEWHERE);
    let proven = false;
    try {
      proven = await emailVerifiedLocally(existing);
    } catch {
      proven = false;
    }
    return { userId: existing.id, revokeCredentials: !proven };
  }

  async function resolveUser(tx: Tx, input: AdmetosSignIn, link: LinkPlan | null, now: Date) {
    const key = { issuer_subject: { issuer: input.issuer, subject: input.subject } };
    const identity = await tx.admetosIdentity.findUnique({ where: key, select: { userId: true, erasedAt: true } });
    if (identity?.erasedAt) throw new AdmetosError(ACCOUNT_ERASED);
    if (identity) {
      await tx.admetosIdentity.update({
        where: key,
        data: { email: input.email, lastSignInAt: now },
      });
      return identity.userId;
    }

    let userId: string;
    if (link) {
      userId = link.userId;
      if (link.revokeCredentials) {
        await tx.apiKey.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now },
        });
        await tx.oauthGrant.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now, revokedReason: "admetos_link" },
        });
      }
    } else {
      const created = await tx.user.create({
        data: {
          clerkId: admetosClerkId(),
          email: input.email,
          ...splitName(input.name),
          // The same new-account grant Clerk provisioning gives.
          plan: "free",
          creditsRemaining: 200,
        },
        select: { id: true },
      });
      userId = created.id;
    }
    // (issuer, subject) and (userId, issuer) are unique: a racing first
    // sign-in, or a second subject for this user, fails here and is retried.
    await tx.admetosIdentity.create({
      data: {
        issuer: input.issuer,
        subject: input.subject,
        userId,
        email: input.email,
        lastSignInAt: now,
      },
    });
    return userId;
  }

  async function resolveWorkspace(tx: Tx, input: AdmetosSignIn): Promise<string> {
    const key = { issuer_orgId: { issuer: input.issuer, orgId: input.org.id } };
    const mapped = await tx.admetosWorkspace.findUnique({ where: key, select: { workspaceId: true, endedAt: true } });
    if (mapped) {
      // An ID token naming the org is Accounts saying the app is in use there again.
      if (mapped.endedAt) await tx.admetosWorkspace.update({ where: key, data: { endedAt: null } });
      // The org name follows the token; plan and meter are never touched.
      await tx.user.update({
        where: { id: mapped.workspaceId },
        data: { workspaceName: input.org.name },
      });
      return mapped.workspaceId;
    }
    const shared=process.env.SCALAR_SHARED_WALLETS==="1";
    const workspace = await tx.user.create({
      data: {
        clerkId: admetosClerkId(),
        accountType: "workspace",
        email: "",
        workspaceName: input.org.name,
        plan: "free",
        creditsRemaining: shared?0:200,
        walletState: shared?"shared":"local",
      },
      select: { id: true },
    });
    await tx.admetosWorkspace.create({
      data: { issuer: input.issuer, orgId: input.org.id, workspaceId: workspace.id },
    });
    if(shared){
      const time=clock();
      await tx.salesWalletTransfer.create({data:{
        userId:workspace.id,issuer:input.issuer,orgId:input.org.id,approvedBy:"admetos:installation",credits:0,
        frozenAt:time,migratedAt:time
      }});
    }
    return workspace.id;
  }

  async function attempt(input: AdmetosSignIn): Promise<AdmetosSignInResult> {
    const link = await planLink(input);
    const now = clock();
    return db.$transaction(async (tx) => {
      // The token's role is only as current as its membership version: one
      // older than a removal or role change already applied would put back
      // what Accounts took away. Refusing rolls back everything below.
      // Use the same lock order as an Accounts role event. A downgraded
      // session also ends any spending authority delegated by this person.
      if (input.org.role === "member")
        await tx.$executeRaw`SELECT 1 FROM admetos_workspaces WHERE issuer=${input.issuer} AND "orgId"=${input.org.id} FOR UPDATE`;
      const admitted = await admitMembershipChange(tx, { issuer: input.issuer, orgId: input.org.id, subject: input.subject }, input.org.membershipVersion, now);
      if (!admitted) throw new AdmetosError(MEMBERSHIP_STALE);
      const userId = await resolveUser(tx, input, link, now);
      const workspaceId = await resolveWorkspace(tx, input);
      const role = mapOrgRole(input.org.role);
      if (role === "member") await withdrawSchedules(tx, workspaceId, userId);
      await tx.teamMember.upsert({
        where: { workspaceId_userId: { workspaceId, userId } },
        update: { role },
        create: { workspaceId, userId, role },
      });
      const session = await tx.admetosSession.create({
        data: {
          issuer: input.issuer,
          sid: input.sid,
          userId,
          workspaceId,
          expiresAt: input.expiresAt,
        },
        select: { id: true },
      });
      return { userId, workspaceId, sessionId: session.id };
    });
  }

  return {
    async signIn(input) {
      try {
        return await attempt(input);
      } catch (e) {
        // Lost a first-sign-in race (identity or org uniqueness). The whole
        // transaction rolled back; the retry reads the winner's rows and
        // links, joins or refuses.
        if (isUniqueViolation(e)) return attempt(input);
        throw e;
      }
    },

    async logout({ issuer, sid, sub, jti, acceptableUntil }) {
      const now = clock();
      // Records past their acceptance window can never match a valid token again.
      await db.admetosLogoutToken.deleteMany({ where: { expiresAt: { lt: now } } });
      try {
        return await db.$transaction(async (tx) => {
          // Inserting the jti IS the replay check: a second delivery collides.
          // The revocation commits with it or not at all, so a failed attempt
          // can be retried by the issuer with the same token.
          await tx.admetosLogoutToken.create({ data: { issuer, jti, expiresAt: acceptableUntil } });
          let userId: string | undefined;
          if (sub) {
            const identity = await tx.admetosIdentity.findUnique({
              where: { issuer_subject: { issuer, subject: sub } },
              select: { userId: true },
            });
            if (!identity) return 0;
            userId = identity.userId;
          }
          const { count } = await tx.admetosSession.updateMany({
            where: {
              issuer,
              revokedAt: null,
              ...(sid ? { sid } : {}),
              ...(userId ? { userId } : {}),
            },
            data: { revokedAt: now },
          });
          return count;
        });
      } catch (e) {
        if (isUniqueViolation(e)) return null;
        throw e;
      }
    },

    async activeSession(sessionId, userId) {
      const session = await db.admetosSession.findUnique({
        where: { id: sessionId },
        select: { userId: true, workspaceId: true, revokedAt: true, expiresAt: true },
      });
      if (!session || session.revokedAt || session.expiresAt <= clock()) return null;
      if (session.userId !== userId) return null;
      return { userId: session.userId, workspaceId: session.workspaceId };
    },

    async revokeSession(sessionId) {
      await db.admetosSession.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: clock() },
      });
    },
  };
}
