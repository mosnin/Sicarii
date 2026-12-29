import { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { parse, read, digest, owner, type Caller } from "./access";
import {
  defaultColumns,
  recordQuery,
  type Core,
  type Selector,
  type ValueType,
  type Definition,
  type Column,
  type Operator,
} from "./contract";
import { getView, readContent } from "./views";
import { resolveQuery, typeFor } from "./rules";

// SQL identifiers and operators come from the server. Values, search
// strings, IDs, option order, dates and cursors are bound parameters.
export const coreSql: Record<Core, Prisma.Sql> = {
  name: Prisma.sql`r.name`,
  email: Prisma.sql`r.email`,
  company: Prisma.sql`r.company`,
  title: Prisma.sql`r.title`,
  phone: Prisma.sql`r.phone`,
  location: Prisma.sql`r.location`,
  domain: Prisma.sql`r.domain`,
  industry: Prisma.sql`r.industry`,
  status: Prisma.sql`r.status::text`,
  source: Prisma.sql`r.source`,
  fitScore: Prisma.sql`r."fitScore"::text`,
  lastContactedAt: Prisma.sql`to_char(r."lastContactedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  createdAt: Prisma.sql`to_char(r."createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  updatedAt: Prisma.sql`to_char(r."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
};
const aliases = [
  Prisma.sql`c0`,
  Prisma.sql`c1`,
  Prisma.sql`c2`,
  Prisma.sql`c3`,
  Prisma.sql`c4`,
  Prisma.sql`c5`,
  Prisma.sql`c6`,
  Prisma.sql`c7`,
];
const operators = {
  eq: Prisma.sql`=`,
  neq: Prisma.sql`<>`,
  lt: Prisma.sql`<`,
  lte: Prisma.sql`<=`,
  gt: Prisma.sql`>`,
  gte: Prisma.sql`>=`,
};
function compare(x: Prisma.Sql, type: ValueType, op: Operator, v: string | null) {
  if (op === "empty") return Prisma.sql`${x} IS NULL`;
  if (op === "present") return Prisma.sql`${x} IS NOT NULL`;
  if (op === "contains") return Prisma.sql`strpos(lower(${x}),lower(${v}::text))>0`;
  if (op === "starts") return Prisma.sql`starts_with(lower(${x}),lower(${v}::text))`;
  const sign = operators[op];
  if (type === "NUMBER") return Prisma.sql`${x} ${sign} ${v}::numeric`;
  if (type === "TEXT") return Prisma.sql`lower(${x}) ${sign} lower(${v}::text)`;
  return Prisma.sql`${x} COLLATE "C" ${sign} ${v}::text`;
}
export type Cell = [value: string | null, revision: number, definitionRevision: number | null];
export type Row = { id: string; cells: (string | null | Cell)[] };
type Result = Row & { rankKey: string | null };
type Resolved = Awaited<ReturnType<typeof resolveQuery>>;
const stale = () => new OpError("The page boundary or query changed. Return to the first page.", 409);

function compile(
  userId: string,
  q: Definition,
  columns: Column[],
  { fields, comparisons }: Resolved,
  ids?: string[],
) {
  const people = q.kind === "contact";
  const table = people ? Prisma.sql`contacts` : Prisma.sql`entities`;
  const refs = new Map([...fields.keys()].map((id, index) => [id, aliases[index]]));
  const joins = [...refs].map(
    ([fieldId, a]) => Prisma.sql`
   LEFT JOIN scalar_crm_values ${a} ON ${a}."fieldId"=${fieldId} AND ${a}."recordId"=r.id AND ${a}."userId"=r."userId"`,
  );
  const from = Prisma.sql`FROM ${table} r ${joins.length ? Prisma.join(joins, " ") : Prisma.empty}`;
  const expr = (s: Selector) => {
    if (s.kind === "core") return coreSql[s.field];
    return Prisma.sql`${refs.get(s.fieldId)!}.value`;
  };
  const typed = (s: Selector) => {
    if (typeFor(s, fields) !== "NUMBER") return expr(s);
    return s.kind === "core" ? Prisma.sql`r."fitScore"` : Prisma.sql`${refs.get(s.fieldId)!}.number`;
  };
  const cells = columns.map((col) => {
    if (typeof col === "string") return coreSql[col];
    const a = refs.get(col.fieldId)!;
    return Prisma.sql`jsonb_build_array(${a}.value,COALESCE(${a}.revision,0),${a}."definitionRevision")`;
  });
  const where = [Prisma.sql`r."userId"=${userId}`];
  if (ids) where.push(Prisma.sql`r.id IN (${Prisma.join(ids)})`);
  if (q.search) {
    const search: Core[] = people ? ["name", "company", "title", "email"] : ["name", "domain", "industry"];
    where.push(
      Prisma.sql`(${Prisma.join(
        search.map((col) => compare(coreSql[col], "TEXT", "contains", q.search!)),
        " OR ",
      )})`,
    );
  }
  if (q.tags) where.push(Prisma.sql`r.tags @> ARRAY[${Prisma.join(q.tags)}]::text[]`);
  if (comparisons.length)
    where.push(
      Prisma.sql`(${Prisma.join(
        comparisons.map(({ f, value }) => compare(typed(f.field), typeFor(f.field, fields), f.op, value)),
        q.logic === "any" ? " OR " : " AND ",
      )})`,
    );
  const field = q.sort?.field;
  let rank = Prisma.sql`r.id`;
  let numeric = false;
  if (field) {
    const type = typeFor(field, fields);
    if (type === "SINGLE_SELECT" && field.kind === "custom") {
      const list = fields.get(field.fieldId)!.options.map((o) => o.id);
      rank = Prisma.sql`array_position(ARRAY[${Prisma.join(list)}]::text[],${expr(field)})`;
      numeric = true;
    } else if (type === "NUMBER") {
      numeric = true;
      rank = typed(field);
    } else if (type === "TEXT") rank = Prisma.sql`lower(${expr(field)}) COLLATE "C"`;
    else rank = Prisma.sql`${expr(field)} COLLATE "C"`;
  }
  return {
    from,
    cells: Prisma.join(cells),
    rank,
    numeric,
    where: Prisma.join(where, " AND "),
    desc: q.sort?.direction === "desc",
  };
}
export function records(c: Caller, raw: unknown) {
  const input = parse(recordQuery, raw);
  const { view, ids, take = 20, cursor } = input;
  if (view ? input.query || input.columns : !input.query)
    throw new OpError("Pass a query or a saved view with its revision.");
  return read(c, "sales_records", async (tx) => {
    const saved = view ? readContent(await getView(tx, c, view.id, view.revision)) : null;
    const q = saved?.definition ?? input.query!;
    const columns = saved?.presentation.columns ?? input.columns ?? defaultColumns(q.kind);
    const resolved = await resolveQuery(tx, c.userId, q, columns);
    const { from, cells, where, rank, desc, numeric } = compile(c.userId, q, columns, resolved, ids);
    const scope = digest(["records/v2", owner(c), view, q, columns, ids]);
    const token = ({ id, rankKey }: Pick<Result, "id" | "rankKey">) =>
      "v2." + id + "." + digest([scope, id, rankKey]);
    const split = q.sort?.field.kind === "custom" && typeFor(q.sort.field, resolved.fields) === "NUMBER";
    let after = Prisma.empty;
    let onlyBlanks = false;
    if (cursor) {
      const id = cursor.split(".")[1];
      const [anchor] = await tx.$queryRaw<Pick<Result, "id" | "rankKey">[]>(Prisma.sql`
       SELECT r.id,(${rank})::text AS "rankKey" ${from} WHERE ${where} AND r.id=${id}`);
      if (!anchor || token(anchor) !== cursor) throw stale();
      const key = anchor.rankKey;
      const value = numeric ? Prisma.sql`${key}::numeric` : Prisma.sql`${key}::text`;
      const sign = desc ? Prisma.sql`<` : Prisma.sql`>`;
      // The stable id tiebreaker stays ascending in both directions. Blank
      // values always trail nonblank values, including descending numbers.
      onlyBlanks = key === null;
      if (split && key !== null) {
        const inclusive = desc ? Prisma.sql`<=` : Prisma.sql`>=`;
        after = Prisma.sql`AND ${rank} ${inclusive} ${value} AND (${rank} ${sign} ${value} OR r.id>${id})`;
      } else
        after = !q.sort
          ? Prisma.sql`AND r.id>${id}`
          : key === null
            ? Prisma.sql`AND ${rank} IS NULL AND r.id>${id}`
            : Prisma.sql`AND (${rank} ${sign} ${value} OR (${rank}=${value} AND r.id>${id}) OR ${rank} IS NULL)`;
    }
    const order = q.sort
      ? Prisma.sql`${rank} ${desc ? Prisma.sql`DESC` : Prisma.sql`ASC`} NULLS LAST, r.id ASC`
      : Prisma.sql`r.id ASC`;
    const select = Prisma.sql`SELECT r.id, jsonb_build_array(${cells}) AS cells,(${rank})::text AS "rankKey" ${from} WHERE ${where}`;
    let list: Result[];
    if (split) {
      // A left join ordered with NULLS LAST forces a full sort of contacts,
      // including those with no value. Seek the numeric index first. Only
      // visit blank rows if the ranked part does not fill the page. Both
      // reads use one authorized snapshot and the same stable tie order.
      const direction = desc ? Prisma.sql`DESC` : Prisma.sql`ASC`;
      list = onlyBlanks
        ? []
        : await tx.$queryRaw<Result[]>(Prisma.sql`
        ${select} AND ${rank} IS NOT NULL ${after}
        ORDER BY ${rank} ${direction}, r.id ASC LIMIT ${take + 1}`);
      if (list.length <= take) {
        const blank = onlyBlanks ? after : Prisma.sql`AND ${rank} IS NULL`;
        const extra = await tx.$queryRaw<Result[]>(Prisma.sql`
          ${select} ${blank} ORDER BY r.id ASC LIMIT ${take + 1 - list.length}`);
        list.push(...extra);
      }
    } else {
      list = await tx.$queryRaw<Result[]>(Prisma.sql`${select} ${after} ORDER BY ${order} LIMIT ${take + 1}`);
    }
    const rows: Row[] = [];
    let bytes = 0;
    // Keep MCP and the browser bounded even with every text column full.
    for (const { id, cells: values } of list.slice(0, take)) {
      const row = { id, cells: values };
      bytes += Buffer.byteLength(JSON.stringify(row));
      if (bytes > 192 * 1024 && rows.length) break;
      rows.push(row);
    }
    return {
      schemaVersion: 2 as const,
      kind: q.kind,
      columns,
      rows,
      ...(list.length > rows.length && { next: token(list[rows.length - 1]) }),
    };
  });
}
