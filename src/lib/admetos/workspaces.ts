import { prisma } from "@/lib/prisma";
import { workspaceDisplayName } from "@/lib/workspace";
import { admetosConfig } from "./config";

// Local membership can suggest an account. It can never establish a session.
// Accounts checks membership again and supplies the actual organization.
export async function availableWorkspaces(userId: string, active: string, q: string, cursor?: string) {
  const issuer = admetosConfig()?.issuer;
  if (!issuer) return { items: [], next: null };
  const rows = await prisma.teamMember.findMany({
    where: {
      userId,
      workspaceId: { not: active, ...(cursor ? { gt: cursor } : {}) },
      workspace: {
        admetosWorkspace: { is: { issuer, endedAt: null } },
        ...(q
          ? {
              OR: [
                { workspaceName: { contains: q, mode: "insensitive" } },
                { firstName: { contains: q, mode: "insensitive" } },
              ],
            }
          : {}),
      },
    },
    select: { role: true, workspace: { select: { id: true, workspaceName: true, firstName: true } } },
    orderBy: { workspaceId: "asc" },
    take: 21,
  });
  return {
    items: rows.slice(0, 20).map(({ role, workspace }) => ({
      id: workspace.id,
      name: workspaceDisplayName(workspace),
      role: role === "admin" ? "Admin" : "Member",
    })),
    next: rows.length > 20 ? rows[19].workspace.id : null,
  };
}

export async function requestedOrganization(userId: string, workspaceId: string, issuer: string) {
  const record = await prisma.teamMember.findUnique({
    where: { workspaceId_userId: { userId, workspaceId } },
    select: {
      workspace: { select: { admetosWorkspace: { select: { orgId: true, issuer: true, endedAt: true } } } },
    },
  });
  const row = record?.workspace.admetosWorkspace;
  return row && row.issuer === issuer && !row.endedAt ? row.orgId : null;
}
