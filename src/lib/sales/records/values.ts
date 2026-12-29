import { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import {
  history,
  saveCells,
  projection,
  snapshot,
  maxChanges,
  maxRefs,
  type CatalogItem,
  type Change,
  type Kind,
  type Ref,
} from "./contract";
import { parse, author, by, read, write, type Caller, type Tx } from "./access";
import { normalize } from "./normalize";
import { resolve } from "./fields";

export function pin(refs: Map<string, number>, field: Ref) {
  const existing = refs.get(field.fieldId);
  if (existing && existing !== field.definitionRevision) throw new OpError("Use one version of each field.");
  refs.set(field.fieldId, field.definitionRevision);
  if (refs.size > maxRefs) throw new OpError("Use no more than eight custom fields at a time.");
}
type Target = { id: string; name: string | null; updatedAt: Date; identity: string | null };
type Stored = { fieldId: string; recordId: string; revision: number; value: string | null };
export type Prepared = Stored & { number: string | null; definitionRevision: number };
export const cellKey = (fieldId: string, recordId: string) => fieldId + ":" + recordId;

export async function current(
  tx: Tx,
  c: Caller,
  kind: Kind,
  refs: Map<string, number>,
  ids: Set<string>,
  writing: boolean,
) {
  const fields = await resolve(tx, c.userId, kind, refs, writing);
  // Acquire target locks in stable order, including records that have no
  // custom cells yet. A delete or another batch cannot cross the revision
  // read and subsequent insert. The import preview takes no locks on rows.
  const from = kind === "contact" ? Prisma.sql`contacts` : Prisma.sql`entities`;
  const identity = kind === "contact" ? Prisma.sql`email` : Prisma.sql`domain`;
  const rows = await tx.$queryRaw<Target[]>(Prisma.sql`
   SELECT id,name,"updatedAt",${identity} AS identity FROM ${from}
   WHERE "userId"=${c.userId} AND id IN (${Prisma.join([...ids])})
   ORDER BY id ${writing ? Prisma.sql`FOR UPDATE` : Prisma.empty}`);
  const cells = await tx.salesCrmValue.findMany({
    where: {
      userId: c.userId,
      recordKind: kind,
      recordId: { in: [...ids] },
      fieldId: { in: [...fields.keys()] },
    },
    select: { recordId: true, fieldId: true, revision: true, value: true },
  });
  return {
    fields,
    targets: new Map(rows.map((r) => [r.id, r])),
    cells: new Map(cells.map((v) => [cellKey(v.fieldId, v.recordId), v])),
  };
}
export function prepare(field: CatalogItem, recordId: string, value: string | null, cell?: Stored): Prepared {
  return {
    fieldId: field.fieldId,
    recordId,
    value,
    number: field.valueType === "NUMBER" ? value : null,
    definitionRevision: field.revision,
    revision: (cell?.revision ?? 0) + 1,
  };
}
export async function commitCells(
  tx: Tx,
  c: Caller,
  batch: string,
  kind: Kind,
  rows: Prepared[],
  source: "manual" | "agent" | "csv" | "workbook",
) {
  if (!rows.length) return 0;
  if (rows.length > maxChanges) throw new OpError("Limit the batch to 500 cells.", 413);
  // Set and history share one SQL statement. Keep NUMERIC as decimal text in
  // transit. Never round-trip an arbitrary customer number through float8.
  const n = await tx.$executeRaw`
  WITH input AS (
    SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(
      "fieldId" text, "recordId" text, "definitionRevision" int, revision int, value text, number numeric)
  ), saved AS (
    INSERT INTO scalar_crm_values
      ("fieldId","recordId","userId","recordKind","contactId","entityId","definitionRevision",revision,value,number,"updatedAt")
    SELECT "fieldId","recordId",${c.userId},${kind},
     CASE WHEN ${kind}='contact' THEN "recordId" END, CASE WHEN ${kind}='company' THEN "recordId" END,
     "definitionRevision",revision,value,number,statement_timestamp() AT TIME ZONE 'UTC' FROM input
    ON CONFLICT ("fieldId","recordId") DO UPDATE SET
      revision=EXCLUDED.revision, "definitionRevision"=EXCLUDED."definitionRevision", value=EXCLUDED.value,
      number=EXCLUDED.number, "updatedAt"=EXCLUDED."updatedAt"
    WHERE scalar_crm_values."userId"=EXCLUDED."userId" AND scalar_crm_values.revision=EXCLUDED.revision-1
    RETURNING "fieldId","recordId","definitionRevision",revision,value
  )
  INSERT INTO scalar_crm_changes ("fieldId","recordId","definitionRevision",revision,value,"actorId",source,batch,"createdAt")
  SELECT "fieldId","recordId","definitionRevision",revision,value,${author(c)},${source},${batch},
    statement_timestamp() AT TIME ZONE 'UTC' FROM saved`;
  if (n !== rows.length) throw new OpError("A value changed. Refresh before retrying.", 409);
  return n;
}
export function setFields(c: Caller, raw: unknown) {
  const q = parse(saveCells, raw);
  const kind = q.changes[0].record.kind;
  const refs = new Map<string, number>(),
    ids = new Set<string>(),
    unique = new Set<string>();
  for (const { field, record } of q.changes) {
    if (record.kind !== kind) throw new OpError("Use records of one kind in a batch.");
    pin(refs, field);
    ids.add(record.id);
    const key = cellKey(field.fieldId, record.id);
    if (unique.has(key)) throw new OpError("Only one change per cell is allowed.");
    unique.add(key);
  }
  return write(c, "sales_set_fields", q, false, async (tx, batch) => {
    const { fields, targets, cells } = await current(tx, c, kind, refs, ids, true);
    if (targets.size !== ids.size) throw new OpError("A record is unavailable in this workspace.", 404);
    const rows = q.changes.map(({ field, record, expectedValueRevision, operation }: Change) => {
      const f = fields.get(field.fieldId)!;
      const cell = cells.get(cellKey(f.fieldId, record.id));
      if ((cell?.revision ?? 0) !== expectedValueRevision)
        throw new OpError("A value changed. Reload the records and review your changes.", 409);
      return prepare(f, record.id, operation.kind === "SET" ? normalize(f, operation.value) : null, cell);
    });
    return {
      updated: await commitCells(tx, c, batch, kind, rows, c.actor.startsWith("human:") ? "manual" : "agent"),
    };
  });
}

export function cellHistory(c: Caller, raw: unknown) {
  const q = parse(history, raw);
  return read(c, "sales_field_history", async (tx) => {
    const where = { userId: c.userId, recordKind: q.record.kind };
    const field = await tx.salesCrmField.findFirst({
      where: { ...where, id: q.fieldId },
      select: { id: true },
    });
    const recordWhere = { where: { userId: c.userId, id: q.record.id }, select: { id: true } };
    const target =
      q.record.kind === "contact"
        ? await tx.contact.findFirst(recordWhere)
        : await tx.entity.findFirst(recordWhere);
    if (!field || !target) throw new OpError("Record or field unavailable.", 404);
    const take = q.take ?? 10;
    const entries = await tx.salesCrmValueChange.findMany({
      where: {
        fieldId: q.fieldId,
        recordId: q.record.id,
        cell: where,
        ...(q.before && { revision: { lt: q.before } }),
      },
      orderBy: { revision: "desc" },
      take: take + 1,
      select: {
        definition: { select: { snapshot: true } },
        revision: true,
        value: true,
        actorId: true,
        createdAt: true,
        batch: true,
        source: true,
      },
    });
    const items = entries.slice(0, take).map(({ definition, actorId, ...entry }) => {
      const s = snapshot.parse(definition.snapshot);
      const selected = s.valueType === "SINGLE_SELECT" ? s.options.find((o) => o.id === entry.value) : null;
      return {
        ...entry,
        actor: by(c, actorId),
        label: s.label,
        definitionRevision: s.revision,
        type: s.valueType,
        ...(selected && { option: selected.label }),
      };
    });
    return { items, ...(entries.length > take && { next: items.at(-1)?.revision }) };
  });
}

export function projectCells(c: Caller, raw: unknown) {
  const q = parse(projection, raw);
  const kind = q.records[0].kind;
  const refs = new Map<string, number>();
  q.fields.forEach((f) => pin(refs, f));
  const ids = new Set(q.records.map((r) => r.id));
  if (
    ids.size !== q.records.length ||
    refs.size !== q.fields.length ||
    q.records.some((r) => r.kind !== kind)
  )
    throw new OpError("Use distinct fields and distinct records of the same kind.");
  return read(c, "sales_records", async (tx) => {
    const { fields, cells, targets } = await current(tx, c, kind, refs, ids, false);
    if (targets.size !== ids.size) throw new OpError("A record is unavailable.", 404);
    const original = cells.size
      ? await tx.$queryRaw<
          {
            fieldId: string;
            recordId: string;
            revision: number;
            definitionRevision: number;
            actorId: string;
            source: string;
            createdAt: Date;
            batch: string;
            snapshot: Prisma.JsonValue;
          }[]
        >(Prisma.sql`
     SELECT h."fieldId",h."recordId",h.revision,h."definitionRevision",h."actorId",h.source,h."createdAt",h.batch,d.snapshot
     FROM scalar_crm_values v JOIN scalar_crm_changes h USING("fieldId","recordId",revision)
     JOIN scalar_crm_field_revisions d ON d."fieldId"=h."fieldId" AND d.revision=h."definitionRevision"
     WHERE v."userId"=${c.userId} AND v."recordKind"=${kind} AND v."fieldId" IN (${Prisma.join([...refs.keys()])})
       AND v."recordId" IN (${Prisma.join([...ids])})`)
      : [];
    const revisions = new Map<string, ReturnType<typeof snapshot.parse>>();
    const history = new Map(
      original.map((h) => {
        const version = h.fieldId + ":" + h.definitionRevision;
        if (!revisions.has(version)) revisions.set(version, snapshot.parse(h.snapshot));
        const { source, batch, createdAt } = h;
        return [
          cellKey(h.fieldId, h.recordId),
          {
            version,
            revision: h.revision,
            provenance: { source, batch, createdAt, actor: by(c, h.actorId) },
          },
        ];
      }),
    );
    return {
      schemaVersion: 1,
      definitions: [...revisions.values()].map(({ actorId, ...s }) => ({ ...s, author: by(c, actorId) })),
      records: q.records.map((record) => ({
        record,
        values: q.fields.map(({ fieldId }) => {
          const field = fields.get(fieldId)!;
          const key = cellKey(fieldId, record.id),
            cell = cells.get(key),
            h = history.get(key);
          if (cell && (!h || h.revision !== cell.revision))
            throw new OpError("The field history needs review.", 409);
          const raw = cell?.value ?? null;
          return {
            fieldId,
            revision: cell?.revision ?? 0,
            currentDefinitionRevision: field.revision,
            definitionRevision: h ? revisions.get(h.version)!.revision : null,
            provenance: h?.provenance ?? null,
            value:
              raw === null
                ? null
                : { type: field.valueType, value: field.valueType === "BOOLEAN" ? raw === "true" : raw },
            deprecatedOption:
              field.valueType === "SINGLE_SELECT" &&
              raw !== null &&
              !field.options.some((o) => o.id === raw && !o.archived),
          };
        }),
      })),
    };
  });
}
