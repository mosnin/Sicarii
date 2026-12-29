import type { Prisma } from "@/generated/prisma/client";

type Tx = Prisma.TransactionClient;
export type GrantOwner = { userId: string; accountId: string };

// Match the order used by Accounts lifecycle events. Two different grants
// can renew together. A disconnect or erasure has to finish on one side of
// the transaction. No remote request is made while these rows are held.
export async function lockOwner(tx: Tx, owner: GrantOwner) {
  if (owner.accountId !== owner.userId) {
    await tx.$executeRaw`SELECT 1 FROM admetos_workspaces
      WHERE "workspaceId" = ${owner.accountId} FOR SHARE`;
  }
  await tx.$executeRaw`SELECT 1 FROM admetos_identities
    WHERE "userId" = ${owner.userId} FOR SHARE`;
}

export const activeIssuer = () => process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "") || undefined;

export function resolveAuthority(
  owner: GrantOwner & {
    workspaceRole: string | null;
    workspaceIssuer: string | null;
    endedAt: Date | null;
    erasedAt: Date | null;
  },
) {
  if (owner.erasedAt) return "removed" as const;
  if (owner.accountId === owner.userId) return null;
  if (!owner.workspaceRole) return "removed" as const;
  if (owner.endedAt || (owner.workspaceIssuer !== null && owner.workspaceIssuer !== activeIssuer()))
    return "paused" as const;
  return { role: owner.workspaceRole };
}

// Removing the installation keeps membership for a possible reinstall.
// Suspend delegated authority for as long as its owning issuer is absent.
// A removed person loses the grant permanently, including personal grants
// when the identity itself is erased. Legacy local accounts have no binding.
export async function grantAuthority(tx: Tx, owner: GrantOwner) {
  const issuer = activeIssuer();
  if (owner.userId === owner.accountId) {
    if (issuer) {
      const identity = await tx.admetosIdentity.findUnique({
        where: { userId_issuer: { userId: owner.userId, issuer } },
        select: { erasedAt: true },
      });
      if (identity?.erasedAt) return "removed" as const;
    }
    return null;
  }
  const membership = await tx.teamMember.findUnique({
    where: { workspaceId_userId: { workspaceId: owner.accountId, userId: owner.userId } },
    select: {
      role: true,
      workspace: { select: { admetosWorkspace: { select: { endedAt: true, issuer: true } } } },
      user: {
        select: {
          admetosIdentities: { where: { erasedAt: { not: null } }, select: { issuer: true, erasedAt: true } },
        },
      },
    },
  });
  const binding = membership?.workspace?.admetosWorkspace;
  const erased = membership?.user?.admetosIdentities.find((id) => id.issuer === issuer);
  return resolveAuthority({
    ...owner,
    workspaceRole: membership?.role ?? null,
    workspaceIssuer: binding?.issuer ?? null,
    endedAt: binding?.endedAt ?? null,
    erasedAt: erased?.erasedAt ?? null,
  });
}
