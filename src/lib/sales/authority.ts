import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import {withdrawMail} from "@/lib/outreach/withdraw-mail";
import { audience } from "./live";
import { keyAllows, keyScope, type KeyScope } from "@/lib/mcp/key-profiles";

type Tx = Prisma.TransactionClient;
type Caller = { userId: string; actor: string };

// The shared lock covers the interval from the last authorization read to
// commit. Revocation takes the exclusive lock on this same mapping. An agent
// already queued on a project must pass this check after it gets its turn.
export async function authorizeWork(tx: Tx, c: Caller, admin = false) {
  const access = await workAccess(tx, c, { admin });
  // Paid tools of the in-app assistant require the operator's current
  // admin role, even after an asynchronous provider call.
  if (access.binding && c.actor.startsWith("internal:"))
    await member(tx, c.userId, c.actor.slice("internal:".length), true);
  return access.binding;
}

type Target = {
  admin?: boolean;
  tool?:
    | "sales_outbox"
    | "sales_review_copy"
    | "sales_campaign_outcomes"
    | "numbers_summary"
    | "sales_analytics"
    | "sales_workbook_plan"
    | "sales_queue_workbook"
    | "sales_workbooks"
    | "sales_workbook_runs"
    | "sales_evaluate_workbook"
    | "sales_save_workbook"
    | "sales_capture_workbook"
    | "sales_fields"
    | "sales_records"
    | "sales_views"
    | "sales_field_history"
    | "sales_set_fields"
    | "sales_save_view"
    | "sales_remove_view"
    | "sales_sdr"
    | "sales_sdr_capacity"
    | "sales_sources"
    | "sales_research_plans"
    | "sales_project"
    | "sales_mailboxes"
    | "sales_request_mailbox"
    | "sales_work"
    | "sales_operations"
    | "sales_task"
    | "sales_plan"
    | "sales_enqueue"
    | "sales_claim"
    | "sales_renew"
    | "sales_finish"
    | "sales_report";
  projectId?: string;
};

type KeyRecord = {
  revokedAt: Date | null;
  expiresAt: Date | null;
  accessProfile: string;
  projectId: string | null;
  now: Date;
};

export async function workAccess(tx: Tx, c: Caller, { admin, tool, projectId }: Target) {
  let key: KeyScope | null = null;
  const [binding] = await tx.$queryRaw<{ endedAt: Date | null; issuer: string; orgId: string }[]>`
    SELECT "endedAt", issuer, "orgId" FROM admetos_workspaces WHERE "workspaceId" = ${c.userId} FOR SHARE`;
  const agent = /^mcp:admetos:(agt_[A-Za-z0-9_]{8,64})$/.exec(c.actor)?.[1];
  if (binding?.endedAt || (agent && !binding)) throw new OpError("Admetos connection ended.", 403);
  if (admin && (!binding || !c.actor.startsWith("human:")))
    throw new OpError("Workspace admin required.", 403);
  const delegated = c.actor.startsWith("mcp:") || c.actor.startsWith("internal:");
  if (delegated) {
    const [settings] = await tx.$queryRaw<{ agentAccessEnabled: boolean }[]>`
      SELECT "agentAccessEnabled" FROM outreach_settings WHERE "userId"=${c.userId} FOR SHARE`;
    if (settings && !settings.agentAccessEnabled) throw new OpError("Agent access is switched off.", 403);
  }
  // API keys, Admetos member tokens and OAuth grants are distinct
  // principals. Do not let a queued request outlive its credential.
  if (c.actor.startsWith("mcp:grant:")) {
    const [active] = await tx.$queryRaw<{ userId: string }[]>`
      SELECT "userId" FROM oauth_grants WHERE id=${c.actor.slice("mcp:grant:".length)}
        AND "accountId"=${c.userId} AND "revokedAt" IS NULL FOR SHARE`;
    if (!active) throw new OpError("Delegation ended.", 403);
    if (binding) await member(tx, c.userId, active.userId);
  } else if (c.actor.startsWith("mcp:") && !agent) {
    const principal = c.actor.slice(4);
    if (principal.includes(":")) throw new OpError("Invalid delegation.", 403);
    const [stored] = await tx.$queryRaw<KeyRecord[]>`
      SELECT "revokedAt", "expiresAt", "accessProfile", "projectId", clock_timestamp() AT TIME ZONE 'UTC' AS now
        FROM api_keys WHERE id=${principal} AND "userId"=${c.userId} FOR SHARE`;
    if (stored) {
      key = keyScope(stored, +stored.now);
      if (!key || stored.revokedAt) throw new OpError("Key expired or revoked.", 403);
      const read =
        tool === "sales_outbox" ||
        tool === "sales_review_copy" ||
        tool === "sales_campaign_outcomes" ||
        tool === "numbers_summary" ||
        tool === "sales_analytics" ||
        tool === "sales_workbook_plan" ||
        tool === "sales_workbooks" ||
        tool === "sales_workbook_runs" ||
        tool === "sales_evaluate_workbook" ||
        tool === "sales_fields" ||
        tool === "sales_views" ||
        tool === "sales_records" ||
        tool === "sales_field_history" ||
        tool === "sales_sdr" ||
        tool === "sales_sdr_capacity" ||
        tool === "sales_sources" ||
        tool === "sales_research_plans" ||
        tool === "sales_mailboxes" ||
        tool === "sales_work" ||
        tool === "sales_task" ||
        tool === "sales_plan" ||
        tool === "sales_operations";
      if (!keyAllows(key.accessProfile, tool ?? "", read))
        throw new OpError("This key does not permit that operation.", 403);
      if (key.projectId && key.projectId !== projectId && !(tool === "sales_work" && !projectId))
        throw new OpError("This key is limited to another project.", 403);
    } else {
      if (!binding) throw new OpError("Key access withdrawn.", 403);
      await member(tx, c.userId, principal);
    }
  }
  if (!binding) return { binding, key, canClaimResearch: false };
  if (agent) {
    const blocked = await tx.admetosAgentBlock.findUnique({
      where: { workspaceId_agentId: { workspaceId: c.userId, agentId: agent } },
      select: { reason: true },
    });
    if (blocked) throw new OpError("Agent access withdrawn.", 403);
  }
  const person = /^(?:human|internal):(.+)$/.exec(c.actor)?.[1];
  const role = person ? await member(tx, c.userId, person, admin) : null;
  if (admin && !person) throw new OpError("Workspace admin required.", 403);
  if (!person && !c.actor.startsWith("mcp:")) throw new OpError("Unknown sales principal.", 403);
  // An unbound workspace, member and project-only key cannot run
  // paid tasks. Do not strand these tasks behind a lease they cannot use.
  // Agent allowance and the live wallet still have to approve at execution.
  const canClaimResearch = !key?.projectId && (!person || role === "admin");
  return { binding, key, canClaimResearch };
}

async function member(tx: Tx, workspaceId: string, userId: string, admin = false) {
  const active = await tx.teamMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true },
  });
  if (!active) throw new OpError("Workspace membership ended.", 403);
  if (admin && active.role !== "admin") throw new OpError("Workspace admin required.", 403);
  return active.role;
}

export async function lockMembership(tx: Tx, workspaceId: string) {
  await tx.$executeRaw` SELECT 1 FROM admetos_workspaces WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
}

// Stop every matching lease and write its next immutable revision together.
// The work may already have had an effect. Only a human can release a hold.
export async function withdrawWork(
  tx: Tx,
  workspaceId: string,
  subject: { agent: string } | { person: string } | { delegate: string } | "workspace" | "agents",
) {
  const person = typeof subject !== "string" && "person" in subject ? subject.person : null;
  const agent = typeof subject !== "string" && "agent" in subject ? subject.agent : null;
  const delegate = typeof subject !== "string" && "delegate" in subject ? subject.delegate : null;
  let mail=0;
  if (subject === "workspace" || subject === "agents" || person){
    await withdrawSchedules(tx,workspaceId,person);
    mail=await withdrawMail(tx,workspaceId,typeof subject==="string"?subject:"person",person);
  }
  const count = await tx.$executeRaw`
    WITH revoked AS (
      UPDATE scalar_sales_tasks AS t
         SET state = 'held', "leaseUntil" = NULL, revision = t.revision + 1,
             result = 'Access withdrawn. Reconcile effects before returning to the queue.',
             "updatedAt" = CURRENT_TIMESTAMP
        FROM scalar_sales_projects AS p
       WHERE p.id = t."projectId" AND p."userId" = ${workspaceId} AND t.state = 'leased'
         AND (${subject === "workspace"}::boolean
           OR (${subject === "agents"}::boolean AND (t.owner LIKE 'mcp:%' OR t.owner LIKE 'internal:%'))
           OR t.owner = 'mcp:' || ${delegate}::text
           OR t.owner = 'mcp:admetos:' || ${agent}::text
           OR t.owner = 'human:' || ${person}::text
           OR t.owner = 'internal:' || ${person}::text
           OR t.owner = 'mcp:' || ${person}::text
           OR t.owner IN (SELECT 'mcp:grant:' || id FROM oauth_grants
                          WHERE "accountId" = ${workspaceId} AND "userId" = ${person}::text))
      RETURNING t.id, t.revision
    )
    INSERT INTO scalar_sales_receipts (id, "taskId", revision, state, actor, action)
    SELECT gen_random_uuid()::text, id, revision, 'held', 'system:admetos', 'withdraw' FROM revoked`;
  if (subject === "workspace")
    await tx.$executeRaw`UPDATE scalar_sales_graph_spaces SET "purgeAt" = CURRENT_TIMESTAMP,
      revision = revision + 1 WHERE "userId" = ${workspaceId}`;
  if ((count||mail) && process.env.SCALAR_LIVE_POSTGRES_URL) {
    await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(workspaceId)})`;
  }
  return count;
}

// Demotion ends the admin mandate only. An active member may still
// authorize individual messages. Re-promotion cannot renew old approvals.
export async function withdrawAdmin(tx:Tx,workspaceId:string,userId:string){
  await withdrawSchedules(tx,workspaceId,userId);
  const changed=await withdrawMail(tx,workspaceId,"admin",userId);
  if(changed&&process.env.SCALAR_LIVE_POSTGRES_URL)
    await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(workspaceId)})`;
}

// Hold the workspace lock before calling. A later reinstallation, promotion
// or reactivation must not revive an earlier human delegation. Existing
// provider reservations still settle against their original receipts.
export async function withdrawSchedules(tx: Tx, workspaceId: string, person: string | null = null) {
  const changed = await tx.$executeRaw`
    WITH stopped AS (
      UPDATE scalar_research_plans
         SET status='paused', reason='authorization', "nextRunAt"=NULL,
             revision=revision+1, "updatedAt"=CURRENT_TIMESTAMP
       WHERE "userId"=${workspaceId} AND status='active'
         AND (${person}::text IS NULL OR "approvedBy"=${person})
       RETURNING id, revision, "specHash", completed
    ), released AS (
      UPDATE scalar_research_runs SET lease=NULL, "leaseUntil"=NULL
        FROM stopped WHERE "planId"=stopped.id AND "finishedAt" IS NULL
    )
    INSERT INTO scalar_research_decisions (id, "userId", "actorId", action, operation, revision, changes)
    SELECT gen_random_uuid()::text, ${workspaceId}, 'system:admetos', 'plan_withdraw', id, revision,
      jsonb_build_object('status','paused','reason','authorization','specHash',"specHash",'completed',completed)
      FROM stopped`;
  if (changed && process.env.SCALAR_LIVE_POSTGRES_URL)
    await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(workspaceId)})`;
  return changed;
}
