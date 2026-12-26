import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";

const hash = (...v: string[]) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function projection(r: {
  revision: number;
  state: string;
  taskId: string;
  task: { projectId: string; project: { userId: string } };
}) {
  const workspace = hash("scalar", r.task.project.userId);
  return {
    workspace,
    project: hash(workspace, r.task.projectId),
    task: hash(workspace, r.taskId),
    revision: r.revision,
    state: r.state,
  };
}
const statement = `UNWIND $rows AS row
MERGE (p:ScalarProject {key:row.project,space:row.workspace})
MERGE (t:ScalarTask {key:row.task,space:row.workspace})
MERGE (p)-[:HAS_SALES_TASK]->(t)
SET t.revision = coalesce(t.revision,-1)
WITH t,row WHERE row.revision >= t.revision
SET t.revision = row.revision,t.state = row.state`;

export async function syncGraph() {
  const { NEO4J_URI, NEO4J_PASSWORD, NEO4J_DATABASE, NEO4J_USERNAME } = process.env;
  if (!NEO4J_URI || !NEO4J_USERNAME || !NEO4J_DATABASE || !NEO4J_PASSWORD)
    throw new OpError("Graph not configured", 503);
  const { hostname } = new URL(NEO4J_URI);
  if (!/^[a-z0-9-]+\.databases\.neo4j\.io$/.test(hostname)) throw new OpError("Expected an Aura database.", 503);
  const items = await prisma.salesReceipt.findMany({
    where: { projectedAt: null },
    select: {
      id: true,
      taskId: true,
      revision: true,
      state: true,
      task: { select: { projectId: true, project: { select: { userId: true } } } },
    },
    orderBy: [{ createdAt: "asc" }, { revision: "asc" }],
    take: 250,
  });
  if (!items.length) return { projected: 0 };
  const url = "https://" + hostname + "/db/" + encodeURIComponent(NEO4J_DATABASE) + "/query/v2";
  const result = await fetch(url, {
    method: "POST",
    body: JSON.stringify({ statement, parameters: { rows: items.map(projection) } }),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Basic " + Buffer.from(NEO4J_USERNAME + ":" + NEO4J_PASSWORD).toString("base64"),
    },
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  const data = await result.json();
  if (!result.ok || data.errors?.length || !data.data) throw new OpError("Graph projection deferred.", 503);
  const update = await prisma.salesReceipt.updateMany({
    where: { id: { in: items.map((i) => i.id) }, projectedAt: null },
    data: { projectedAt: new Date() },
  });
  return { projected: update.count };
}
