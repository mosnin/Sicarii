import { prisma } from "@/lib/prisma";
import { activeIssuer } from "./authority";

type Snapshot = {
  tokenId: string;
  grantId: string;
  userId: string;
  accountId: string;
  scopes: string[];
  resource: string | null;
  clientId: string;
  clientName: string;
  kind: string;
  revokedAt: Date | null;
  grantRevokedAt: Date | null;
  disabledAt: Date | null;
  expiresAt: Date;
  lastUsedAt: Date | null;
  workspaceRole: string | null;
  workspaceIssuer: string | null;
  endedAt: Date | null;
  erasedAt: Date | null;
};

// This is the common path for every direct MCP call. The unique token hash
// anchors one indexed read. All authorization decisions see one PostgreSQL
// snapshot, including a role demotion between calls. Never cache this row.
export async function accessSnapshot(hash: string): Promise<Snapshot | undefined> {
  const [row] = await prisma.$queryRaw<Snapshot[]>`
    SELECT t.id AS "tokenId", t."grantId", t.kind, t.scopes, t.resource,
           t."expiresAt", t."lastUsedAt", t."revokedAt",
           g."accountId", g."userId", g."revokedAt" AS "grantRevokedAt",
           c."clientId", c."disabledAt", COALESCE(g."reviewedName", c.name) AS "clientName",
           (SELECT m.role FROM team_members m
              WHERE m."workspaceId" = g."accountId" AND m."userId" = g."userId") AS "workspaceRole",
           w.issuer AS "workspaceIssuer", w."endedAt",
           (SELECT i."erasedAt" FROM admetos_identities i
              WHERE i."userId" = g."userId" AND i.issuer = ${activeIssuer() ?? null}) AS "erasedAt"
    FROM oauth_tokens t
    JOIN oauth_grants g ON g.id = t."grantId"
    JOIN LATERAL (
      SELECT "clientId", "disabledAt", name FROM oauth_clients WHERE id = g."clientRowId" LIMIT 1
    ) c ON true
    LEFT JOIN admetos_workspaces w ON w."workspaceId" = g."accountId"
    WHERE t."tokenHash" = ${hash}`;
  return row;
}
