import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { audience } from "./live";

type Tx = Prisma.TransactionClient;
type Caller = { userId: string; actor: string };

// The shared lock covers the interval from the last authorization read to
// commit. Revocation takes the exclusive lock on this same mapping. An agent
// already queued on a project must pass this check after it gets its turn.
export async function authorizeWork(tx: Tx, c: Caller, admin = false) {
  const [binding] = await tx.$queryRaw<{ endedAt: Date | null; issuer: string; orgId: string }[]>`
    SELECT "endedAt", issuer, "orgId" FROM admetos_workspaces WHERE "workspaceId" = ${c.userId} FOR SHARE`;
  const agent = /^mcp:admetos:(agt_[A-Za-z0-9_]{8,64})$/.exec(c.actor)?.[1];
  if (binding?.endedAt || (agent && !binding)) throw new OpError("Admetos connection ended.", 403);
  if (admin && (!binding || !c.actor.startsWith("human:")))
    throw new OpError("Workspace admin required.", 403);
  if (!binding) return;
  if (agent) {
    const blocked = await tx.admetosAgentBlock.findUnique({
      where: { workspaceId_agentId: { workspaceId: c.userId, agentId: agent } },
      select: { reason: true },
    });
    if (blocked) throw new OpError("Agent access withdrawn.", 403);
  }
  const person = /^(?:human|internal):(.+)$/.exec(c.actor)?.[1];
  if (person) {
    const active = await tx.teamMember.findUnique({
      where: { workspaceId_userId: { workspaceId: c.userId, userId: person } },
      select: { role: true },
    });
    if (!active) throw new OpError("Workspace membership ended.", 403);
    if (admin && active.role !== "admin") throw new OpError("Workspace admin required.", 403);
  }
  if (admin && !person) throw new OpError("Workspace admin required.", 403);
  if (c.actor.startsWith("mcp:grant:")) {
    const active = await tx.oauthGrant.findFirst({
      where: { id: c.actor.slice("mcp:grant:".length), accountId: c.userId, revokedAt: null },
      select: { id: true },
    });
    if (!active) throw new OpError("Delegation ended.", 403);
  }
  return binding;
}

export async function lockMembership(tx: Tx, workspaceId: string) {
  await tx.$executeRaw` SELECT 1 FROM admetos_workspaces WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
}

// Stop every matching lease and write its next immutable revision together.
// The work may already have had an effect. Only a human can release a hold.
export async function withdrawWork(
  tx: Tx,
  workspaceId: string,
  subject: { agent: string } | { person: string } | "workspace",
) {
  const person = subject !== "workspace" && "person" in subject ? subject.person : null;
  const agent = subject !== "workspace" && "agent" in subject ? subject.agent : null;
  const count = await tx.$executeRaw`
    WITH revoked AS (
      UPDATE scalar_sales_tasks AS t
         SET state = 'held', "leaseUntil" = NULL, revision = t.revision + 1,
             result = 'Access withdrawn. Reconcile effects before returning to the queue.',
             "updatedAt" = CURRENT_TIMESTAMP
        FROM scalar_sales_projects AS p
       WHERE p.id = t."projectId" AND p."userId" = ${workspaceId} AND t.state = 'leased'
         AND (${subject === "workspace"}::boolean
           OR t.owner = 'mcp:admetos:' || ${agent}::text
           OR t.owner = 'human:' || ${person}::text
           OR t.owner = 'internal:' || ${person}::text
           OR t.owner = 'mcp:' || ${person}::text
           OR t.owner IN (SELECT 'mcp:grant:' || id FROM oauth_grants
                          WHERE "accountId" = ${workspaceId} AND "userId" = ${person}::text))
      RETURNING t.id, t.revision
    )
    INSERT INTO scalar_sales_receipts (id, "taskId", revision, state, actor)
    SELECT gen_random_uuid()::text, id, revision, 'held', 'system:admetos' FROM revoked`;
  if (count && process.env.SCALAR_LIVE_POSTGRES_URL) {
    await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(workspaceId)})`;
  }
  return count;
}
