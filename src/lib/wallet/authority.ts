import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { authorizeWork } from "@/lib/sales/authority";
import { hash, principal, type Principal } from "./context";
import { configuration, type WalletTarget } from "./client";

export type Tx = Prisma.TransactionClient;
export const changed = () =>
  new OpError("The workspace wallet changed. Review the current balance before continuing.", 409);
export const paused = () =>
  new OpError("The workspace wallet transfer is in progress. Finish it before paid work.", 409);
export const localOnly = () =>
  new OpError("The local wallet is closed. Use Admetos billing for this workspace.", 409);
export async function account(tx: Tx, userId: string) {
  const [user] = await tx.$queryRaw<
    {
      id: string;
      creditsRemaining: number;
      reservedCredits: number;
      walletState: string;
      plan: string;
      stripeCustomerId: string | null;
    }[]
  >`SELECT id,"creditsRemaining","reservedCredits","walletState",plan,"stripeCustomerId" FROM users WHERE id=${userId} FOR UPDATE`;
  if (!user) throw new OpError("Workspace unavailable.", 404);
  return user;
}

// Resolve people only in the current session. Background work is limited to
// the listed code paths and uses neither a browser token nor a guessed agent.
export async function actorFor(userId: string): Promise<Principal> {
  const active = principal(userId);
  if (active) return active;
  const { getAuthContextOrNull } = await import("@/lib/auth-utils");
  const ctx = await getAuthContextOrNull();
  if (!ctx || ctx.account.id !== userId)
    throw new OpError("Verify the current Admetos workspace to authorize this charge.", 403);
  return { surface: "human", actor: "human:" + ctx.actor.id, userId };
}
export function attribution(userId: string, p: Principal | undefined) {
  return {
    surface: p?.surface ?? "local",
    agentId:
      p?.surface === "mcp" ? (/^mcp:admetos:(agt_[A-Za-z0-9_]{8,64})$/.exec(p.actor)?.[1] ?? null) : null,
    actorHash: p ? hash(userId, p.surface === "job" ? "job:" + p.job : p.actor) : null,
  };
}
export async function activeTarget(tx: Tx, userId: string) {
  const [binding] = await tx.$queryRaw<(WalletTarget & { endedAt: Date | null })[]>`
    SELECT "orgId",issuer,"endedAt" FROM admetos_workspaces WHERE "workspaceId"=${userId} FOR SHARE`;
  if (!binding || binding.endedAt || configuration()?.token.issuer !== binding.issuer)
    throw new OpError("Admetos wallet access is unavailable for this workspace.", 403);
  return { orgId: binding.orgId, issuer: binding.issuer };
}
export async function currentTarget(
  tx: Tx,
  userId: string,
  previous?: { issuer: string | null; orgId: string | null },
) {
  const target = await activeTarget(tx, userId);
  const transfer = await tx.salesWalletTransfer.findUnique({ where: { userId } });
  if (
    !transfer?.migratedAt ||
    target.orgId !== transfer.orgId ||
    target.issuer !== transfer.issuer ||
    (previous && (previous.orgId !== target.orgId || previous.issuer !== target.issuer))
  )
    throw changed();
  return target;
}

export async function chargeAuthority(tx: Tx, userId: string, p: Principal) {
  const target = await currentTarget(tx, userId);
  if (p.userId && p.userId !== userId) throw changed();
  if (p.surface !== "job") {
    const binding = await authorizeWork(tx, { userId, actor: p.actor }, p.surface === "human");
    if (binding?.orgId !== target.orgId || binding.issuer !== target.issuer) throw changed();
    if (p.surface === "mcp" && !p.actor.startsWith("mcp:admetos:")) {
      const key = p.actor.slice(4);
      const memberId = key.startsWith("grant:")
        ? (await tx.oauthGrant.findUnique({ where: { id: key.slice(6) }, select: { userId: true } }))?.userId
        : key;
      const full = await tx.apiKey.findFirst({
        where: { id: key, userId, accessProfile: "workspace", revokedAt: null },
        select: { id: true },
      });
      if (
        !full &&
        (!memberId ||
          !(await tx.teamMember.findFirst({
            where: { workspaceId: userId, userId: memberId, role: "admin" },
            select: { id: true },
          })))
      )
        throw new OpError("A current workspace admin must authorize spending.", 403);
    }
  }
  if (p.surface !== "human") {
    const [settings] = await tx.$queryRaw<{ agentAccessEnabled: boolean; agentMayBuy: boolean }[]>`
      SELECT "agentAccessEnabled","agentMayBuy" FROM outreach_settings WHERE "userId"=${userId} FOR SHARE`;
    if (settings && (!settings.agentAccessEnabled || !settings.agentMayBuy))
      throw new OpError("Agent spending is paused.", 403);
  }
  return target;
}
