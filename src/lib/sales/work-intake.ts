import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { checkSpec, researchSpec, sameCheck, workbookCheck } from "./research-spec";
import { topology } from "./topology";

type Tx = Prisma.TransactionClient;
export const kinds = ["research", "qualify", "draft", "review", "follow_up"] as const;
export const key = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((s) => !s.includes("\0"), "Invalid key.");
const entry = z
  .object({
    key,
    title: z.string().trim().min(1).max(240),
    kind: z.enum(kinds),
    check: researchSpec.optional(),
    dependsOn: z.array(key).max(16).optional(),
    estimateSeconds: z.number().int().min(1).max(86400).optional(),
    dueAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export const batch = z.object({ projectId: z.string().uuid(), tasks: z.array(entry).min(1).max(100) });

export async function insertTasks(
  tx: Tx,
  actor: string,
  { projectId, tasks }: z.infer<typeof batch>,
  origin: "manual" | "workbook" = "manual",
) {
  const wanted = new Set(tasks.flatMap((t) => [t.key, ...(t.dependsOn ?? [])]));
  const existing = await tx.salesTask.findMany({
    where: { projectId, requestKey: { in: [...wanted] } },
    select: {
      id: true,
      title: true,
      requestKey: true,
      kind: true,
      check: true,
      state: true,
      estimateSeconds: true,
      dueAt: true,
      prerequisites: { select: { requiredId: true } },
    },
  });
  const known = new Map(existing.map((t) => [t.requestKey, t]));
  const ids = new Map(existing.map((t) => [t.requestKey, t.id]));
  for (const t of tasks) if (!ids.has(t.key)) ids.set(t.key, randomUUID());

  // Older entries cannot refer to newer work. Edges are immutable, so a
  // new cycle must be wholly inside this batch. Include referenced older
  // work as roots without loading an entire project graph.
  const submitted = new Set(tasks.map((t) => t.key));
  topology([
    ...existing.filter((t) => !submitted.has(t.requestKey)).map((t) => ({ id: t.requestKey, parents: [] })),
    ...tasks.map((t) => ({ id: t.key, parents: t.dependsOn ?? [] })),
  ]);

  const rows: Prisma.SalesTaskCreateManyInput[] = [];
  const edges: Prisma.SalesTaskDependencyCreateManyInput[] = [];
  for (const t of tasks) {
    const prev = known.get(t.key);
    const check = t.check ? checkSpec(t.check) : undefined;
    if (check && workbookCheck(check) && origin !== "workbook")
      throw new OpError("Use the workbook planner to bind a CRM record to this research task.");
    if (check && t.kind !== "research") throw new OpError("Only a research task can require a Treg check.");
    const parents = t.dependsOn ?? [];
    const dueAt = t.dueAt ? new Date(t.dueAt) : null;
    if (dueAt && !Number.isFinite(dueAt.getTime())) throw new OpError("Invalid deadline.");
    if (prev) {
      const before = new Set(prev.prerequisites.map((e) => e.requiredId));
      if (
        prev.title !== t.title ||
        prev.kind !== t.kind ||
        !sameCheck(prev.check, check) ||
        prev.estimateSeconds !== (t.estimateSeconds ?? null) ||
        prev.dueAt?.getTime() !== dueAt?.getTime() ||
        before.size !== parents.length ||
        parents.some((p) => !before.has(ids.get(p)!))
      )
        throw new OpError("A task key already belongs to different work.", 409);
      continue;
    }
    const id = ids.get(t.key)!;
    const state = parents.every((p) => known.get(p)?.state === "done") ? "ready" : "waiting";
    rows.push({
      id,
      projectId,
      requestKey: t.key,
      title: t.title,
      kind: t.kind,
      ...(check ? { check } : {}),
      state,
      estimateSeconds: t.estimateSeconds ?? null,
      dueAt,
    });
    for (const p of parents) edges.push({ projectId, taskId: id, requiredId: ids.get(p)! });
  }
  if (rows.length) {
    // The transaction owns the project lock. A stable, local intake order
    // survives timestamp ties, replica skew and partial replay of a batch.
    const high = await tx.salesTask.aggregate({ where: { projectId }, _max: { ordinal: true } });
    const start = high._max.ordinal ?? 0;
    if (start + rows.length > 2147483647) throw new OpError("Start a new project for further work.", 422);
    rows.forEach((row, i) => {
      row.ordinal = start + i + 1;
    });
    await tx.salesTask.createMany({ data: rows });
    if (edges.length) await tx.salesTaskDependency.createMany({ data: edges });
    await tx.salesReceipt.createMany({
      data: rows.map((t) => ({ taskId: t.id!, revision: 0, actor, state: t.state! })),
    });
  }
  return { added: rows.length, duplicates: tasks.length - rows.length };
}

// Only direct children of this completion can become ready. Every wake-up
// receives exactly one revision and receipt in the same transaction.
export async function unlock(tx: Tx, projectId: string, done: string[]) {
  if (!done.length) return 0;
  return tx.$executeRaw`
    WITH activated AS (
      UPDATE scalar_sales_tasks AS t SET state = 'ready', revision = t.revision+1,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE t."projectId" = ${projectId} AND t.state='waiting'
        AND EXISTS (SELECT 1 FROM scalar_sales_dependencies e
           WHERE e."projectId"=t."projectId" AND e."taskId"=t.id AND e."requiredId"=ANY(${done}::text[]))
        AND NOT EXISTS (SELECT 1 FROM scalar_sales_dependencies e
           JOIN scalar_sales_tasks p ON p.id=e."requiredId" AND p."projectId"=e."projectId"
           WHERE e."projectId"=t."projectId" AND e."taskId"=t.id AND p.state <> 'done')
      RETURNING t.id,t.revision
    )
    INSERT INTO scalar_sales_receipts (id,"taskId",revision,state,actor)
    SELECT gen_random_uuid()::text,id,revision,'ready','system:prerequisites' FROM activated`;
}
