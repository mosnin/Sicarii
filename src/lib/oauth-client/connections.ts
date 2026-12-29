import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { lockMembership } from "@/lib/sales/authority";
import { revokeLocked } from "./revocation";
import { metadataClient } from "./registration";

type Viewer = { accountId: string; actorId: string; admin: boolean };
type Scope = "personal" | "workspace";
type Tx = Prisma.TransactionClient;
const page = 10;
const active = (at: Date) => ({ revokedAt: null, rotatedAt: null, expiresAt: { gt: at } });

function returnHost(uri: string) {
  try {
    return new URL(uri).host || "Local application";
  } catch {
    return "Unknown address";
  }
}

// A workspace grant belongs to one actor and account, even when a human
// has several Admetos memberships. Only the active admin can see team grants.
// Personal access is always an explicit, actor-bound view.
async function authority(tx: Tx, viewer: Viewer, scope: Scope, change = false) {
  const { accountId, actorId } = viewer;
  if (change) await lockMembership(tx, accountId);
  if (accountId === actorId) {
    if (scope !== "personal") throw new OpError("Choose personal connections.", 403);
    return { accountId, userId: actorId };
  }
  const workspace = await tx.admetosWorkspace.findUnique({
    where: { workspaceId: accountId },
    select: { endedAt: true, issuer: true },
  });
  const membership = await tx.teamMember.findUnique({
    where: { workspaceId_userId: { workspaceId: accountId, userId: actorId } },
    select: { role: true },
  });
  if (
    !workspace ||
    workspace.endedAt ||
    workspace.issuer !== process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "") ||
    !membership
  )
    throw new OpError("Sign in to this Admetos workspace again.", 403);
  if (scope === "personal") return { accountId: actorId, userId: actorId };
  if (membership.role === "admin" && viewer.admin) return { accountId };
  return { accountId, userId: actorId };
}

function boundary(cursor?: string) {
  if (!cursor) return {};
  const [stamp, id, ...extra] = cursor.split("~");
  const createdAt = new Date(stamp);
  if (
    extra.length ||
    !id ||
    !/^[\w-]{1,120}$/.test(id) ||
    !Number.isFinite(createdAt.getTime()) ||
    createdAt.toISOString() !== stamp
  )
    throw new OpError("Refresh to see the current connections.");
  return { OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }] };
}

export async function listConnections(viewer: Viewer, scope: Scope, cursor?: string) {
  const before = boundary(cursor);
  return prisma.$transaction(
    async (tx) => {
      const permitted = await authority(tx, viewer, scope);
      const now = new Date();
      const rows = await tx.oauthGrant.findMany({
        where: {
          ...permitted,
          revokedAt: null,
          AND: [
            before,
            {
              OR: [
                { tokens: { some: active(now) } },
                { codes: { some: { consumedAt: null, expiresAt: { gt: now } } } },
              ],
            },
          ],
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: page + 1,
        select: {
          id: true,
          userId: true,
          createdAt: true,
          reviewedName: true,
          scopes: true,
          redirectUri: true,
          client: { select: { name: true, disabledAt: true, clientType: true } },
          user: { select: { firstName: true, lastName: true, email: true } },
          tokens: {
            where: { lastUsedAt: { not: null } },
            orderBy: { lastUsedAt: "desc" },
            select: { lastUsedAt: true },
            take: 1,
          },
        },
      });
      const visible = rows.slice(0, page);
      // Aggregate expiry by kind. Never materialize token values, codes or hashes.
      const life = visible.length
        ? await tx.oauthToken.groupBy({
            by: ["grantId", "kind"],
            where: { grantId: { in: visible.map((g) => g.id) }, ...active(now) },
            _max: { expiresAt: true },
          })
        : [];
      const last = visible.at(-1);
      return {
        items: visible.map((g) => {
          const name = [g.user.firstName, g.user.lastName].filter(Boolean).join(" ");
          const lifetime = life.filter((l) => l.grantId === g.id);
          const renewable = lifetime.find((l) => l.kind === "refresh")?._max.expiresAt;
          const expiry = renewable ?? lifetime.find((l) => l.kind === "access")?._max.expiresAt;
          return {
            id: g.id,
            app: g.reviewedName ?? g.client.name,
            host: returnHost(g.redirectUri),
            registration: metadataClient(g.client.clientType) ? "metadata" : "dynamic",
            actor: g.userId === viewer.actorId ? "You" : name || g.user.email || "Team member",
            scopes: g.scopes,
            approved: g.createdAt.toISOString(),
            used: g.tokens[0]?.lastUsedAt?.toISOString() ?? null,
            status: g.client.disabledAt
              ? "Disabled"
              : renewable
                ? "Renewable"
                : expiry
                  ? "One hour"
                  : "Pending",
            expiry: expiry?.toISOString() ?? null,
          };
        }),
        next: rows.length > page && last ? last.createdAt.toISOString() + "~" + last.id : null,
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export type Connections = Awaited<ReturnType<typeof listConnections>>;

export async function disconnect(viewer: Viewer, scope: Scope, id: string) {
  return prisma.$transaction(async (tx) => {
    const permitted = await authority(tx, viewer, scope, true);
    const grant = await tx.oauthGrant.findFirst({
      where: { ...permitted, id },
      select: { accountId: true, userId: true },
    });
    if (!grant) throw new OpError("Connection not found in this account.", 404);
    const changed = await revokeLocked(
      tx,
      grant.accountId,
      id,
      grant.userId === viewer.actorId ? "user" : "admin",
      viewer.actorId,
    );
    return { disconnected: true, changed };
  });
}
