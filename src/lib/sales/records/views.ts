import type { SalesCrmView } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { parse, read, write, lock, owner, author, type Caller, type Tx } from "./access";
import { viewList, content, saveView, removeView, type Kind, type Content } from "./contract";
import { workAccess } from "../authority";
import { references, resolveQuery, ensureKind } from "./rules";

function visible(c: Caller) {
  return { userId: c.userId, OR: [{ owner: owner(c) }, { visibility: "WORKSPACE" }] };
}
function decoded(v: SalesCrmView) {
  const data = parse(content, {
    schemaVersion: 2,
    name: v.name,
    visibility: v.visibility,
    definition: v.definition,
    presentation: v.presentation,
  });
  ensureKind(data.definition.kind, v.recordKind);
  return data;
}
export async function getView(tx: Tx, c: Caller, id: string, revision?: number) {
  const row = await tx.salesCrmView.findFirst({ where: { ...visible(c), id } });
  if (!row) throw new OpError("This view is unavailable.", 404);
  if (revision !== undefined && row.revision !== revision)
    throw new OpError("The view changed. Reload before continuing.", 409);
  return row;
}
export function readContent(v: SalesCrmView): Content {
  return decoded(v);
}
export function listViews(c: Caller, raw: unknown) {
  const q = parse(viewList, raw);
  if (q.id && (q.before || q.take)) throw new OpError("Read one view or list a page.");
  return read(c, "sales_views", async (tx) => {
    const take = q.take ?? 20;
    const rows = await tx.salesCrmView.findMany({
      where: {
        ...visible(c),
        recordKind: q.kind,
        ...(q.id && { id: q.id }),
        ...(q.before && { id: { lt: q.before } }),
      },
      orderBy: { id: "desc" },
      take: take + 1,
    });
    if (q.id && !rows.length) throw new OpError("This view is unavailable.", 404);
    const page = rows.slice(0, take);
    const views = page.map(decoded);
    const refs = views.map((v) => references(v.definition, v.presentation.columns));
    const ids = [...new Set(refs.flatMap((ref) => [...ref.keys()]))];
    const fields = ids.length
      ? await tx.salesCrmField.findMany({
          where: { userId: c.userId, recordKind: q.kind, id: { in: ids }, archivedAt: null },
          select: { id: true, revision: true },
        })
      : [];
    const fresh = new Map(fields.map((f) => [f.id, f.revision]));
    const items = page.map((v, i) => ({
      id: v.id,
      name: v.name,
      visibility: views[i].visibility,
      revision: v.revision,
      mine: v.owner === owner(c),
      stale: [...refs[i]].some(([id, n]) => fresh.get(id) !== n),
      ...(q.id && { content: views[i] }),
    }));
    return { items, ...(rows.length > take && { next: items.at(-1)?.id }) };
  });
}
async function editable(tx: Tx, c: Caller, id: string, revision: number) {
  await lock(tx, "view:" + c.userId + ":" + id);
  const row = await getView(tx, c, id, revision);
  if (row.visibility === "WORKSPACE") await workAccess(tx, c, { admin: true });
  if (row.visibility === "PRIVATE" && row.owner !== owner(c))
    throw new OpError("Only the owner can edit a private view.", 403);
  return row;
}
export function storeView(c: Caller, raw: unknown) {
  const q = parse(saveView, raw);
  const { definition, presentation, name, visibility, existing } = q;
  const recordKind: Kind = definition.kind;
  const shared = visibility === "WORKSPACE";
  return write(c, "sales_save_view", q, shared, async (tx) => {
    const data = { name, definition, presentation, visibility, changedBy: author(c) };
    const prior = existing ? await editable(tx, c, existing.id, existing.revision) : null;
    if (prior) {
      ensureKind(recordKind, prior.recordKind);
      if (!shared && prior.owner !== owner(c))
        throw new OpError("Only the owner can make this view private.", 403);
    }
    await resolveQuery(tx, c.userId, definition, presentation.columns, true);
    const userId = c.userId;
    const who = owner(c);
    if (prior?.visibility !== visibility) {
      await lock(tx, "views:" + userId + ":" + recordKind);
      const count = await tx.salesCrmView.count({
        where: { userId, recordKind, ...(shared ? { visibility } : { owner: who, visibility }) },
      });
      if (count >= 100) throw new OpError("Remove an old view before adding another.", 409);
    }
    if (prior) {
      const updated = await tx.salesCrmView.update({
        where: { id: prior.id },
        data: { ...data, revision: { increment: 1 } },
      });
      return { id: updated.id, revision: updated.revision };
    }
    const row = await tx.salesCrmView.create({ data: { ...data, userId, recordKind, owner: who } });
    return { id: row.id, revision: row.revision };
  });
}
export function deleteView(c: Caller, raw: unknown) {
  const q = parse(removeView, raw);
  return write(c, "sales_remove_view", q, false, async (tx) => {
    const row = await editable(tx, c, q.id, q.revision);
    await tx.salesCrmView.delete({ where: { id: row.id } });
    return { id: row.id, removed: true };
  });
}
