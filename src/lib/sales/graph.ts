import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { validGraph } from "@/lib/deployment";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { authorizeWork, lockMembership } from "./authority";
import type { Caller } from "./work";
import { audience } from "./live";

const hash = (...v: string[]) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const spaceOf = (userId: string) => hash("scalar", userId);
type Receipt = {
  revision: number;
  state: string;
  taskId: string;
  task: { projectId: string; project: { userId: string }; prerequisites?: { requiredId: string }[] };
};
export function projection(r: Receipt, generation = 0) {
  const workspace = spaceOf(r.task.project.userId);
  return {
    workspace,
    project: hash(workspace, r.task.projectId),
    task: hash(workspace, r.taskId),
    revision: r.revision,
    state: r.state,
    generation,
    parents: (r.task.prerequisites ?? []).map((p) => hash(workspace, p.requiredId)),
  };
}

// A fence prevents an old timed-out request from recreating a removed
// workspace. The self-assignments acquire write locks before comparisons.
const statement = `UNWIND $rows AS row
MERGE (f:ScalarGraphFence {key:row.workspace})
SET f.minimum = coalesce(f.minimum,0)
WITH f,row WHERE coalesce(row.generation,0) >= f.minimum
MERGE (p:ScalarProject {key:row.project,space:row.workspace})
MERGE (t:ScalarTask {key:row.task,space:row.workspace})
MERGE (p)-[:HAS_SALES_TASK]->(t)
SET t.revision = coalesce(t.revision,-1)
WITH t,row WHERE row.revision >= t.revision
SET t.revision = row.revision,t.state = row.state
FOREACH (parent IN coalesce(row.parents,[]) |
  MERGE (v:ScalarTask {key:parent,space:row.workspace})
  MERGE (t)-[:REQUIRES]->(v))
RETURN count(t)`;

// Only delete Scalar-owned nodes and edges in this space. A foreign
// relationship must fail the transaction rather than cascade into it.
const purgeStatement = `MERGE (f:ScalarGraphFence {key:$space})
SET f.minimum = coalesce(f.minimum,0)
SET f.minimum = CASE WHEN f.minimum < $minimum THEN $minimum ELSE f.minimum END
WITH f
MATCH (n) WHERE (n:ScalarTask OR n:ScalarProject) AND n.space=f.key
WITH n LIMIT 500
OPTIONAL MATCH (n)-[r:HAS_SALES_TASK|REQUIRES]-(m)
WHERE (m:ScalarTask OR m:ScalarProject) AND m.space=n.space
WITH collect(DISTINCT n) AS nodes, collect(DISTINCT r) AS edges
FOREACH (e IN edges | DELETE e)
FOREACH (x IN nodes | DELETE x)
RETURN size(nodes)`;

export function graphConfigured() {
  const { NEO4J_URI, NEO4J_PASSWORD, NEO4J_DATABASE, NEO4J_USERNAME } = process.env;
  return Boolean(validGraph(NEO4J_URI,NEO4J_DATABASE) && NEO4J_USERNAME?.trim() && NEO4J_PASSWORD?.trim());
}

async function run(query: string, parameters: object) {
  const { NEO4J_URI, NEO4J_PASSWORD, NEO4J_DATABASE, NEO4J_USERNAME } = process.env;
  if (!NEO4J_URI || !NEO4J_USERNAME || !NEO4J_DATABASE || !NEO4J_PASSWORD)
    throw new OpError("Graph not configured.", 503);
  const { hostname } = new URL(NEO4J_URI);
  if (!/^[a-z0-9-]+\.databases\.neo4j\.io$/.test(hostname) || !/^[A-Za-z0-9_-]{1,63}$/.test(NEO4J_DATABASE))
    throw new OpError("Expected an Aura database.", 503);
  const url = "https://" + hostname + "/db/" + encodeURIComponent(NEO4J_DATABASE) + "/query/v2";
  const r = await fetch(url, {
    method: "POST",
    body: JSON.stringify({ statement: query, parameters }),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Basic " + Buffer.from(NEO4J_USERNAME + ":" + NEO4J_PASSWORD).toString("base64"),
    },
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  const data = await r.json();
  const count = data.data?.values?.[0]?.[0];
  if (!r.ok || data.errors?.length || !Number.isSafeInteger(count) || count < 0)
    throw new OpError("Graph projection deferred.", 503);
  return count as number;
}

export const preference = z
  .object({ revision: z.number().int().nonnegative(), enabled: z.boolean() })
  .strict();
export async function setGraph(c: Caller, input: z.infer<typeof preference>) {
  return prisma.$transaction(async (tx) => {
    await lockMembership(tx, c.userId);
    await authorizeWork(tx, c, true);
    const space = spaceOf(c.userId);
    const current = await tx.salesGraphSpace.findUnique({ where: { space } });
    if ((current?.revision ?? 0) !== input.revision)
      throw new OpError("Graph setting changed. Refresh first.", 409);
    if (input.enabled && !graphConfigured()) throw new OpError("Graph not configured.", 503);
    const data = {
      enabled: input.enabled,
      ...(!input.enabled ? { purgeAt: new Date() } : {}),
      revision: input.revision + 1,
    };
    const row = await tx.salesGraphSpace.upsert({
      where: { space },
      create: { space, userId: c.userId, ...data },
      update: data,
    });
    if (process.env.SCALAR_LIVE_POSTGRES_URL)
      await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(c.userId)})`;
    return { revision: row.revision, enabled: row.enabled, purgeAt: row.purgeAt };
  });
}
export async function graphStatus(c: Caller) {
  return prisma.$transaction(async (tx) => {
    await authorizeWork(tx, c, true);
    const current = await tx.salesGraphSpace.findUnique({ where: { space: spaceOf(c.userId) } });
    const backlog = await tx.salesReceipt.aggregate({
      where: { task: { project: { userId: c.userId } }, projectedAt: null },
      _count: true,
      _min: { createdAt: true },
    });
    return {
      configured: graphConfigured(),
      enabled: current?.enabled ?? true,
      revision: current?.revision ?? 0,
      purgeAt: current?.purgeAt ?? null,
      lastSyncAt: current?.lastSyncAt ?? null,
      pending: backlog._count,
      oldest: backlog._min.createdAt,
    };
  });
}

// An expired runner may safely repeat the same projection. No database
// connection is held while waiting on Aura. A failed request never acks work.
const pump = "work-v1";
async function acquire() {
  const token = randomUUID();
  const changed = await prisma.$executeRaw`
   INSERT INTO scalar_sales_graph_pumps (id,token,"leaseUntil")
   VALUES (${pump},${token},CURRENT_TIMESTAMP + INTERVAL '45 seconds')
   ON CONFLICT (id) DO UPDATE SET token=EXCLUDED.token,"leaseUntil"=EXCLUDED."leaseUntil"
   WHERE scalar_sales_graph_pumps."leaseUntil"<=CURRENT_TIMESTAMP`;
  return changed === 1 ? token : null;
}
async function clean() {
  const retired = await prisma.salesGraphSpace.findFirst({
    where: { OR: [{ purgeAt: { not: null } }, { userId: null }] },
    orderBy: [{ purgeAt: "asc" }, { space: "asc" }],
  });
  if (!retired) return 0;
  const { space, userId, revision } = retired;
  const removed = await run(purgeStatement, { space, minimum: userId ? revision : revision + 1 });
  if (removed === 500) return removed;
  await prisma.$transaction(async (tx) => {
    if (!userId) {
      await tx.salesGraphSpace.deleteMany({ where: { space, userId: null, revision } });
      return;
    }
    const saved = await tx.salesGraphSpace.updateMany({
      where: { space, userId, revision },
      data: { purgeAt: null, lastSyncAt: null },
    });
    if (saved.count)
      await tx.$executeRaw`
     UPDATE scalar_sales_receipts r SET "projectedAt"=NULL
     FROM scalar_sales_tasks t JOIN scalar_sales_projects p ON p.id=t."projectId"
     WHERE r."taskId"=t.id AND r.revision=t.revision AND p."userId"=${userId}`;
  });
  return removed;
}

type Head = {
  userId: string;
  projectId: string;
  taskId: string;
  revision: number;
  state: string;
  parents: string[];
};
async function stage(issuer: string) {
  return prisma.$transaction(async (tx) => {
    // Coalesce multiple changes to a single current task state. Only
    // installed workspaces from the configured issuer are eligible.
    const heads = await tx.$queryRaw<Head[]>`
     WITH pending AS (
       SELECT t.id,t."projectId",p."userId",t.revision,t.state
       FROM scalar_sales_receipts r
       JOIN scalar_sales_tasks t ON t.id=r."taskId"
       JOIN scalar_sales_projects p ON p.id=t."projectId"
       JOIN admetos_workspaces w ON w."workspaceId"=p."userId"
       LEFT JOIN scalar_sales_graph_spaces g ON g."userId"=p."userId"
       WHERE r."projectedAt" IS NULL AND w.issuer=${issuer} AND w."endedAt" IS NULL
         AND g."purgeAt" IS NULL AND coalesce(g.enabled,true)
       ORDER BY r."createdAt",r.id LIMIT 1000 FOR SHARE OF w
     ), chosen AS (SELECT DISTINCT * FROM pending LIMIT 250)
     SELECT c.id AS "taskId",c."projectId",c."userId",c.revision,c.state,
       ARRAY(SELECT e."requiredId" FROM scalar_sales_dependencies e
         WHERE e."taskId"=c.id AND e."projectId"=c."projectId" ORDER BY e."requiredId") AS parents
     FROM chosen c ORDER BY c."userId",c.id`;
    if (!heads.length) return [];
    const users = [...new Set(heads.map((h) => h.userId))];
    await tx.salesGraphSpace.createMany({
      data: users.map((userId) => ({ space: spaceOf(userId), userId })),
      skipDuplicates: true,
    });
    const spaces = await tx.salesGraphSpace.findMany({
      where: { userId: { in: users }, enabled: true, purgeAt: null },
    });
    const active = new Map(spaces.map((s) => [s.userId, s.revision]));
    return heads
      .filter((h) => active.has(h.userId))
      .map((h) => {
        const generation = active.get(h.userId)!;
        return {
          taskId: h.taskId,
          revision: h.revision,
          row: projection(
            {
              ...h,
              task: {
                projectId: h.projectId,
                project: { userId: h.userId },
                prerequisites: h.parents.map((requiredId) => ({ requiredId })),
              },
            },
            generation,
          ),
        };
      });
  });
}
async function projectBatch(issuer: string) {
  const batch = await stage(issuer);
  if (!batch.length) return { projected: 0, tasks: 0 };
  const accepted = await run(statement, { rows: batch.map((x) => x.row) });
  if (accepted !== batch.length) throw new OpError("Graph acknowledgement incomplete.", 503);
  const projected = await prisma.$transaction(async (tx) => {
    const ack = batch.map(({ taskId, revision, row }) => ({ taskId, revision, generation: row.generation }));
    const n = await tx.$executeRaw`
     UPDATE scalar_sales_receipts r SET "projectedAt"=CURRENT_TIMESTAMP
     FROM jsonb_to_recordset(${JSON.stringify(ack)}::jsonb) AS a("taskId" text, revision int,generation int),
       scalar_sales_tasks t,scalar_sales_projects p,scalar_sales_graph_spaces s
     WHERE r."taskId"=a."taskId" AND r.revision<=a.revision AND r."projectedAt" IS NULL
       AND t.id=r."taskId" AND t."projectId"=p.id AND p."userId"=s."userId"
       AND s.enabled AND s."purgeAt" IS NULL AND s.revision=a.generation`;
    await tx.salesGraphSpace.updateMany({
      where: { space: { in: [...new Set(batch.map((x) => x.row.workspace))] }, enabled: true, purgeAt: null },
      data: { lastSyncAt: new Date() },
    });
    return n;
  });
  return { projected, tasks: batch.length };
}

export async function syncGraph() {
  const issuer = process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "");
  if (!graphConfigured() || !issuer) throw new OpError("Graph or issuer not configured.", 503);
  const token = await acquire();
  if (!token) return { projected: 0, tasks: 0, purged: 0, busy: true };
  try {
    const purged = await clean();
    const { projected, tasks } = await projectBatch(issuer);
    await prisma.salesGraphPump.updateMany({
      where: { id: pump, token },
      data: { lastOk: new Date(), failures: 0, leaseUntil: new Date(0) },
    });
    return { projected, tasks, purged, busy: false };
  } catch {
    await prisma.salesGraphPump.updateMany({
      where: { id: pump, token },
      data: { lastError: new Date(), failures: { increment: 1 }, leaseUntil: new Date(0) },
    });
    throw new OpError("Graph projection deferred.", 503);
  }
}
