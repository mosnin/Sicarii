import { randomUUID } from "node:crypto";
import { Prisma, type SalesCrmField } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import {
  archive,
  define,
  revise,
  kind,
  valueType,
  fieldLog,
  fieldList,
  maxFields,
  snapshot,
  type Option,
  type CatalogItem,
  type Snapshot,
  type Kind,
} from "./contract";
import { checkDefinition } from "./normalize";
import { parse, write, read, lock, author, by, type Caller, type Tx } from "./access";

const missing = () => new OpError("Field unavailable in this workspace.", 404);
export function item(row: SalesCrmField): CatalogItem {
  const { id, revision, recordKind, key, label, description, options, archivedAt } = row;
  return {
    fieldId: id,
    revision,
    recordKind: kind.parse(recordKind),
    key,
    label,
    description,
    valueType: valueType.parse(row.valueType),
    options: options as Option[],
    archived: !!archivedAt,
  };
}
export async function fields(c: Caller, raw: unknown) {
  const q = parse(fieldList, raw);
  if (q.ids && q.before) throw new OpError("Use field IDs or a page cursor.");
  return read(c, "sales_fields", async (tx) => {
    const take = q.take ?? 20;
    const rows = await tx.salesCrmField.findMany({
      where: {
        userId: c.userId,
        recordKind: q.kind,
        ...(!q.archived && { archivedAt: null }),
        ...(q.before && { id: { lt: q.before } }),
        ...(q.ids && { id: { in: q.ids } }),
      },
      orderBy: { id: "desc" },
      take: take + 1,
    });
    const items = rows.slice(0, take).map(item);
    return { items, ...(rows.length > take && { next: items.at(-1)?.fieldId }) };
  });
}
export async function fieldHistory(c: Caller, raw: unknown) {
  const q = parse(fieldLog, raw);
  return read(c, "sales_fields", async (tx) => {
    const log = await tx.salesCrmFieldRevision.findMany({
      where: {
        fieldId: q.fieldId,
        field: { userId: c.userId },
        ...(q.before && { revision: { lt: q.before } }),
      },
      orderBy: { revision: "desc" },
      take: 11,
      select: { snapshot: true },
    });
    if (!log.length && !q.before) throw missing();
    const items = log.slice(0, 10).map((row) => {
      const { actorId, ...s } = snapshot.parse(row.snapshot);
      return { ...s, author: by(c, actorId) };
    });
    return { items, ...(log.length > 10 && { next: items.at(-1)?.revision }) };
  });
}
async function recordRevision(tx: Tx, c: Caller, entry: CatalogItem) {
  const { fieldId, revision } = entry;
  const state: Snapshot = {
    ...entry,
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    actorId: author(c),
  };
  await tx.salesCrmFieldRevision.create({ data: { fieldId, revision, snapshot: state } });
  return { id: fieldId, revision, archived: entry.archived };
}
export function createField(c: Caller, raw: unknown) {
  const q = parse(define, raw);
  const { recordKind, key, label, description, options } = q;
  const { userId } = c;
  return write(c, "field_admin", q, true, async (tx) => {
    const entry = {
      fieldId: randomUUID(),
      recordKind,
      key,
      label,
      description,
      options,
      valueType: q.valueType,
      revision: 1,
      archived: false,
    };
    checkDefinition(entry);
    await lock(tx, "catalog:" + userId + ":" + recordKind);
    const count = await tx.salesCrmField.count({ where: { userId, recordKind } });
    if (count >= maxFields) throw new OpError("The field catalog is full for this record type.", 409);
    if (
      await tx.salesCrmField.findUnique({
        where: { userId_recordKind_key: { userId, recordKind, key } },
        select: { id: true },
      })
    )
      throw new OpError("This key already belongs to a field, including archived fields.", 409);
    await tx.salesCrmField.create({
      data: {
        id: entry.fieldId,
        userId,
        recordKind,
        key,
        label,
        description,
        options,
        valueType: q.valueType,
      },
    });
    return recordRevision(tx, c, entry);
  });
}
export function editField(c: Caller, raw: unknown, change: "revise" | "archive") {
  const q = change === "revise" ? parse(revise, raw) : parse(archive, raw);
  return write(c, "field_admin", q, true, async (tx) => {
    const [stored] = await tx.$queryRaw<SalesCrmField[]>`
     SELECT * FROM scalar_crm_fields WHERE id=${q.fieldId} AND "userId"=${c.userId} FOR UPDATE`;
    if (!stored) throw missing();
    const prev = item(stored);
    if (prev.revision !== q.definitionRevision)
      throw new OpError("The field changed. Read the latest version.", 409);
    if ("archived" in q ? q.archived === prev.archived : prev.archived)
      throw new OpError("Check the current field status before editing.", 409);
    const meta =
      "archived" in q
        ? { archived: q.archived }
        : { label: q.label, description: q.description, options: q.options };
    const entry = { ...prev, ...meta, revision: prev.revision + 1 };
    checkDefinition(entry, prev);
    const { revision, label, description, options } = entry;
    await tx.salesCrmField.update({
      where: { id: q.fieldId },
      data: { revision, label, description, options, archivedAt: entry.archived ? new Date() : null },
    });
    return recordRevision(tx, c, entry);
  });
}

export async function resolve(
  tx: Tx,
  userId: string,
  recordKind: Kind,
  refs: Map<string, number>,
  writing = false,
) {
  if (!refs.size) return new Map<string, CatalogItem>();
  const found = await tx.$queryRaw<SalesCrmField[]>(Prisma.sql`
   SELECT * FROM scalar_crm_fields WHERE "userId"=${userId} AND "recordKind"=${recordKind}
   AND id IN (${Prisma.join([...refs.keys()])}) ORDER BY id
   ${writing ? Prisma.sql`FOR SHARE` : Prisma.empty}`);
  if (found.length !== refs.size) throw missing();
  if (found.some((f) => f.archivedAt || refs.get(f.id) !== f.revision))
    throw new OpError(
      "A field was changed or archived. Refresh the field definitions and review the selection.",
      409,
    );
  return new Map(found.map((f) => [f.id, item(f)]));
}
