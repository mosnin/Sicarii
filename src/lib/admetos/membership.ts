/**
 * Accounts' membership version (contracts `MembershipVersion`,
 * `membershipChangeApplies`).
 *
 * Accounts stamps `membershipVersion` on member.removed, member.role_changed
 * and person.erased, and on the `org` claim of every person token. It grows
 * with every change to one person's membership in one org and is never
 * reset. Events arrive in any order and more than once, and a person can sign
 * in with a token minted before a change Scalar already applied. Scalar keeps
 * the newest version it applied per (issuer, org, person) in
 * admetos_membership_marks, which outlives the membership and the workspace,
 * and applies nothing older.
 */

import type { Prisma } from "@/generated/prisma/client";

type MarkDb = Pick<Prisma.TransactionClient, "admetosMembershipMark">;
export type MembershipKey = { issuer: string; orgId: string; subject: string };

/** A version as Accounts stamps it: a whole number from 1. Anything else reads as unstamped. */
export function readMembershipVersion(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

/** Not older than the newest change applied; unstamped only while nothing stamped has been applied. */
export function membershipChangeApplies(mark: number | undefined, version: number | undefined): boolean {
  if (version === undefined) return mark === undefined;
  return mark === undefined || version >= mark;
}

export async function membershipMark(db: MarkDb, k: MembershipKey): Promise<number | undefined> {
  const row = await db.admetosMembershipMark.findUnique({ where: { issuer_orgId_subject: k }, select: { version: true } });
  return row?.version ?? undefined;
}

/**
 * Whether a change to this person's membership applies, moving the mark to
 * its version when it does and is stamped. Call in the transaction that
 * applies the change; on false, change nothing.
 */
export async function admitMembershipChange(db: MarkDb, k: MembershipKey, version: number | undefined, now = new Date()): Promise<boolean> {
  const mark = await membershipMark(db, k);
  if (!membershipChangeApplies(mark, version)) return false;
  if (version === undefined) return true;
  if (mark === undefined) await db.admetosMembershipMark.create({ data: { ...k, version, updatedAt: now } });
  // Only ever forward, so two writers racing end on the larger.
  else await db.admetosMembershipMark.updateMany({ where: { ...k, version: { lt: version } }, data: { version, updatedAt: now } });
  return true;
}
