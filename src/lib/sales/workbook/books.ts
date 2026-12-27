import { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { author, by, owner, lock, parse, read, write, type Caller, type Tx } from "../records/access";
import { resolve } from "../records/fields";
import { workAccess } from "../authority";
import { hash } from "../research-ledger";
import { archive, definition, history, list, runs, save, type Definition } from "./contract";
import { compile, references } from "./formula";

const visible = (c: Caller) => ({ userId: c.userId, OR: [{ owner: owner(c) }, { visibility: "WORKSPACE" }] });
const gone = () => new OpError("Workbook unavailable in this workspace.", 404);
const changed = () => new OpError("The workbook changed. Open the current revision before continuing.", 409);
const unpack = (d: unknown) => parse(definition, d);
const spaceKey = (c: Caller, id: string) => "workbook:" + c.userId + ":" + id;
export async function getBook(tx: Tx, c: Caller, id: string, writing = false) {
  if (writing) await lock(tx, spaceKey(c, id));
  const row = await tx.salesWorkbook.findFirst({ where: { id, ...visible(c) } });
  if (!row) throw gone();
  return row;
}
async function getRevision(tx: Tx, bookId: string, revision: number) {
  const row = await tx.salesWorkbookVersion.findUnique({ where: { bookId_revision: { bookId, revision } } });
  if (!row) throw gone();
  return { ...row, definition: unpack(row.definition) };
}
export async function recipe(tx: Tx, c: Caller, input: { id: string; revision: number }, writing = false) {
  const b = await getBook(tx, c, input.id, writing);
  if (b.archivedAt || b.revision !== input.revision) throw changed();
  const v = await getRevision(tx, b.id, b.revision);
  if (v.archived || v.definition.kind !== b.recordKind) throw changed();
  return v.definition;
}
export function listBooks(c: Caller, raw: unknown) {
  const q = parse(list, raw);
  if ((q.id && (q.take || q.before)) || (q.revision && !q.id))
    throw new OpError("Choose a workbook revision or a page of workbooks.");
  return read(c, "sales_workbooks", async (tx) => {
    const take = q.take ?? 15;
    const books = await tx.salesWorkbook.findMany({
      where: {
        ...visible(c),
        recordKind: q.kind,
        ...(q.id
          ? { id: q.id }
          : { ...(!q.archived && { archivedAt: null }), ...(q.before && { id: { lt: q.before } }) }),
      },
      orderBy: { id: "desc" },
      take: take + 1,
    });
    if (q.id && !books.length) throw gone();
    const items = await Promise.all(
      books.slice(0, take).map(async (b) => {
        const v = q.id ? await getRevision(tx, b.id, q.revision ?? b.revision) : undefined;
        return {
          id: b.id,
          name: b.name,
          kind: b.recordKind,
          revision: b.revision,
          visibility: b.visibility,
          archived: !!b.archivedAt,
          updatedAt: b.updatedAt,
          queuedMicros: b.queuedMicros,
          ...(v && {
            version: {
              name: v.name,
              revision: v.revision,
              archived: v.archived,
              actor: by(c, v.actor),
              createdAt: v.createdAt,
              definition: v.definition,
            },
          }),
        };
      }),
    );
    return { items, ...(books.length > take && { next: items.at(-1)?.id }) };
  });
}
export function bookHistory(c: Caller, raw: unknown) {
  const q = parse(history, raw);
  return read(c, "sales_workbooks", async (tx) => {
    const b = await getBook(tx, c, q.id);
    const take = q.take ?? 12;
    const versions = await tx.salesWorkbookVersion.findMany({
      where: { bookId: b.id, ...(q.before && { revision: { lt: q.before } }) },
      orderBy: { revision: "desc" },
      take: take + 1,
      select: { revision: true, archived: true, name: true, actor: true, createdAt: true },
    });
    const items = versions.slice(0, take).map((v) => ({ ...v, actor: by(c, v.actor) }));
    return { items, ...(versions.length > take && { next: items.at(-1)?.revision }) };
  });
}
async function append(
  tx: Tx,
  c: Caller,
  b: { id: string; name: string; revision: number; archivedAt: Date | null },
  spec: Definition,
) {
  await tx.salesWorkbookVersion.create({
    data: {
      bookId: b.id,
      userId: c.userId,
      revision: b.revision,
      name: b.name,
      archived: !!b.archivedAt,
      actor: author(c),
      definition: spec,
    },
  });
  return { id: b.id, revision: b.revision, archived: !!b.archivedAt };
}
export function saveBook(c: Caller, raw: unknown) {
  const q = parse(save, raw);
  const kind = q.definition.kind;
  if (Buffer.byteLength(JSON.stringify(q.definition)) > 65536)
    throw new OpError("Limit workbook definitions to 64 KiB.", 413);
  return write(c, "sales_save_workbook", q, q.visibility === "WORKSPACE", async (tx) => {
    const before = q.existing ? await getBook(tx, c, q.existing.id, true) : null;
    if (before && (before.archivedAt || before.revision !== q.existing?.revision)) throw changed();
    if (before && (before.recordKind !== kind || before.visibility !== q.visibility))
      throw new OpError("Save a copy to change the audience or record type.");
    if (!before) {
      await lock(tx, spaceKey(c, "capacity"));
      const count = await tx.salesWorkbook.count({
        where:
          q.visibility === "WORKSPACE"
            ? { userId: c.userId, visibility: "WORKSPACE" }
            : { userId: c.userId, owner: owner(c), visibility: "PRIVATE" },
      });
      if (count >= 250)
        throw new OpError("Update an existing workbook. This collection has 250 workbooks.", 409);
    }
    const catalog = await resolve(tx, c.userId, kind, references(q.definition), true);
    compile(q.definition, catalog);
    const book = before
      ? await tx.salesWorkbook.update({
          where: { id: before.id },
          data: { revision: { increment: 1 }, name: q.name, queuedMicros: 0 },
        })
      : await tx.salesWorkbook.create({
          data: {
            userId: c.userId,
            recordKind: kind,
            name: q.name,
            owner: owner(c),
            visibility: q.visibility,
          },
        });
    return append(tx, c, book, q.definition);
  });
}
export function archiveBook(c: Caller, raw: unknown) {
  const q = parse(archive, raw);
  return write(c, "workbook_archive", q, false, async (tx) => {
    const b = await getBook(tx, c, q.id, true);
    if (b.visibility === "WORKSPACE") await workAccess(tx, c, { admin: true });
    if (!c.actor.startsWith("human:")) throw new OpError("Only a member can archive workbooks.", 403);
    if (b.revision !== q.revision || !!b.archivedAt === q.archived) throw changed();
    const v = await getRevision(tx, b.id, b.revision);
    const book = await tx.salesWorkbook.update({
      where: { id: b.id },
      data: { revision: { increment: 1 }, archivedAt: q.archived ? new Date() : null },
    });
    return append(tx, c, book, v.definition);
  });
}
export function runHistory(c: Caller, raw: unknown) {
  const q = parse(runs, raw);
  if (q.runId && (q.before || q.take)) throw new OpError("Choose one run or a page of history.");
  return read(c, "sales_workbook_runs", async (tx) => {
    const b = await getBook(tx, c, q.id);
    const take = q.take ?? 12;
    const where = { bookId: b.id, userId: c.userId };
    const older = q.before
      ? await tx.salesWorkbookRun.findFirst({
          where: { ...where, id: q.before },
          select: { id: true, createdAt: true },
        })
      : undefined;
    if (q.before && !older) throw gone();
    const results = await tx.salesWorkbookRun.findMany({
      where: {
        ...where,
        ...(q.runId
          ? { id: q.runId }
          : older
            ? {
                OR: [
                  { createdAt: { lt: older.createdAt } },
                  { createdAt: older.createdAt, id: { lt: older.id } },
                ],
              }
            : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: take + 1,
      select: {
        id: true,
        createdAt: true,
        actor: true,
        revision: true,
        action: true,
        summary: true,
        ...(q.runId && { batch: true }),
      },
    });
    if (q.runId && !results.length) throw gone();
    const isAdmin =
      q.runId &&
      c.actor.startsWith("human:") &&
      (
        await tx.teamMember.findUnique({
          where: { workspaceId_userId: { workspaceId: c.userId, userId: c.actor.slice(6) } },
          select: { role: true },
        })
      )?.role === "admin";
    // A workspace may spread these checks across multiple owners. Never
    // disclose the worker's operation ID to another delegated principal.
    const rows = q.runId
      ? await tx.salesWorkbookRow.findMany({
          where: { runId: q.runId, userId: c.userId },
          select: {
            recordId: true,
            trail: true,
            projectId: true,
            taskId: true,
            task: { select: { state: true, revision: true } },
          },
          orderBy: { sequence: Prisma.SortOrder.asc },
        })
      : [];
    const tasks = rows.flatMap((r) => r.taskId ?? []);
    const receipts = new Map<string, { operationId: string; validUntil: Date }>();
    if (tasks.length && (isAdmin || !c.actor.startsWith("human:"))) {
      const { binding } = await workAccess(tx, c, { tool: "sales_workbook_runs" });
      if (binding && binding.issuer === process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "")) {
        const links = await tx.salesResearchRequest.findMany({
          where: {
            userId: c.userId,
            orgId: binding.orgId,
            workTaskId: { in: tasks },
            state: "settled",
            receiptId: { not: null },
            costMicros: { not: null },
            purgeAt: { gt: new Date() },
            ...(!isAdmin && { actorHash: hash(c.userId + "|" + c.actor) }),
          },
          orderBy: { workRevision: "desc" },
          select: { id: true, workTaskId: true, purgeAt: true },
          take: 50,
        });
        for (const op of links)
          if (op.workTaskId && op.purgeAt && !receipts.has(op.workTaskId))
            receipts.set(op.workTaskId, { operationId: op.id, validUntil: op.purgeAt });
      }
    }
    const items = results.slice(0, take).map((v) => {
      const details = q.runId
        ? rows.map((row) => {
            const trail = { ...(row.trail as Prisma.JsonObject) };
            if (!isAdmin && v.actor !== author(c)) delete trail.operationId;
            const receipt = row.taskId && row.task?.state === "done" ? receipts.get(row.taskId) : undefined;
            return { ...row, trail, ...(receipt && { receipt }) };
          })
        : undefined;
      return { ...v, actor: by(c, v.actor), ...(details && { rows: details }) };
    });
    return { items, ...(results.length > take && { next: items.at(-1)?.id }) };
  });
}
