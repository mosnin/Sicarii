#!/usr/bin/env node
// Read-only release check for the exact database the app will query.
// Compare with the checked-in schema, never log a connection URL or row data.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { pgConnection } from "../src/lib/postgres-options.ts";
import { queueLayout, sameOrder } from "./mail-indexes.mjs";
import { inspectDealIndex } from "./opportunity-index.mjs";
import { matchesRecordCheck, recordChecks } from "./record-constraints.mjs";
import { tablesFromSchema, API_ROLES } from "./lockdown-sql.mjs";

const file = (name) => readFileSync(new URL("../prisma/" + name, import.meta.url), "utf8");
const names = (s) => Array.from(s.matchAll(/"([^"]+)"/g), (m) => m[1]);
const typeOf = (s) =>
  s
    .replace(/^TIMESTAMP\(3\)$/i, "timestamp(3) without time zone")
    .replace(/^DECIMAL\(/i, "numeric(")
    .replace(/"/g, "")
    .replace(/^(\w+\.)?vector\(/i, "vector(")
    .toLowerCase();
export function expectedStorage() {
  const sql = file("supabase-setup.sql");
  const tables = tablesFromSchema(file("schema.prisma"));
  const columns = [],
    indexes = [],
    links = [],
    enums = [];
  for (const [, table, body] of sql.matchAll(/^CREATE TABLE IF NOT EXISTS "(\w+)" \(\n([\s\S]*?)^\);/gm)) {
    for (const [, column, definition] of body.matchAll(/^ +"(\w+)" (.+)$/gm)) {
      columns.push({
        table,
        column,
        name: table + "." + column,
        type: typeOf(definition.split(/ NOT NULL| DEFAULT|,$/)[0]),
        required: definition.includes(" NOT NULL"),
      });
    }
    const pk = /CONSTRAINT "(\w+)" PRIMARY KEY \(([^)]+)\)/.exec(body);
    if (!pk) throw Error("Missing primary key in the generated layout.");
    indexes.push({ table, name: pk[1], columns: names(pk[2]), unique: true, primary: true, method: "btree" });
  }
  for (const [, unique, name, table, method, body] of sql.matchAll(
    /^CREATE (UNIQUE )?INDEX IF NOT EXISTS "(\w+)"\s+ON "(\w+)"(?: USING (\w+))?\s*\(([^)]+)\);/gm,
  )) {
    indexes.push({
      name,
      table,
      columns: names(body),
      unique: !!unique,
      primary: false,
      method: method?.toLowerCase() ?? "btree",
    });
  }
  const action = { CASCADE: "c", RESTRICT: "r", "SET NULL": "n", "NO ACTION": "a", "SET DEFAULT": "d" };
  for (const [, table, name, left, target, right, onDelete, onUpdate] of sql.matchAll(
    /ALTER TABLE "(\w+)" ADD CONSTRAINT "(\w+)" FOREIGN KEY \(([^)]+)\) REFERENCES "(\w+)"\(([^)]+)\) ON DELETE (CASCADE|RESTRICT|SET NULL|NO ACTION|SET DEFAULT) ON UPDATE (CASCADE|RESTRICT|SET NULL|NO ACTION|SET DEFAULT);/g,
  )) {
    links.push({
      table,
      name,
      left: names(left),
      target,
      right: names(right),
      del: action[onDelete],
      update: action[onUpdate],
    });
  }
  for (const [, name, values] of sql.matchAll(/CREATE TYPE "(\w+)" AS ENUM \(([^)]+)\)/g)) {
    enums.push({ name, labels: Array.from(values.matchAll(/'([^']+)'/g), (m) => m[1]) });
  }
  indexes.push(...queueLayout(sql));
  const declared = new Set(columns.map((c) => c.table));
  if (
    !tables.length ||
    tables.length !== declared.size ||
    !tables.every((t) => declared.has(t)) ||
    indexes.length !== tables.length + (sql.match(/^CREATE (?:UNIQUE )?INDEX /gm) ?? []).length ||
    links.length !== (sql.match(/ ADD CONSTRAINT .* FOREIGN KEY /g) ?? []).length ||
    enums.length !== (sql.match(/CREATE TYPE .* AS ENUM /g) ?? []).length
  )
    throw Error("Regenerate and review the storage contract.");
  return { tables, columns, indexes, links, enums };
}

const equal = (a, b) => a.length === b.length && a.every((part, i) => part === b[i]);

// One consistent snapshot of catalog metadata. Legacy extra columns and
// indexes are permitted. Only expected names are included in diagnostics.
export async function verifyStorage(client, schema = "public") {
  const expected = expectedStorage();
  const missing = [];
  const check = (ok, type, name) => {
    if (!ok) missing.push({ type, name });
  };
  const query = async (sql) => (await client.query(sql, [schema, expected.tables])).rows;
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SET LOCAL statement_timeout = '8s'");
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL intervalstyle = 'postgres'");
    const {
      rows: [target],
    } = await client.query(
      "SELECT NOT pg_is_in_recovery() AND current_setting('default_transaction_read_only')='off' AS primary_db, current_schema() AS chosen",
    );
    check(target.primary_db, "primary", "runtime database");
    check(target.chosen === schema, "schema", "search path");
    const { rows: meta } = await client.query(
      `
     SELECT c.relname as name,c.relrowsecurity AS rls,
       NOT c.relforcerowsecurity AND NOT pg_catalog.row_security_active(c.oid) AS owner_rows,
       NOT EXISTS(SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid=c.oid) AS private,
       NOT EXISTS(
         SELECT FROM pg_catalog.pg_roles r WHERE r.rolname=ANY($3::text[]) AND (
           pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
           OR pg_catalog.has_any_column_privilege(r.oid,c.oid,'SELECT, INSERT, UPDATE, REFERENCES'))
       ) AS api_closed,
       has_table_privilege(c.oid,'SELECT') AND has_table_privilege(c.oid,'INSERT')
        AND has_table_privilege(c.oid,'UPDATE') AND has_table_privilege(c.oid,'DELETE') AS access
     FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) AND c.relkind IN ('r','p')`,
      [schema, expected.tables, API_ROLES],
    );
    const tables = new Map(meta.map((t) => [t.name, t]));
    for (const table of expected.tables) {
      const row = tables.get(table);
      check(row, "table", table);
      if (row) {
        check(row.rls, "row security", table);
        check(row.access && row.owner_rows, "runtime privileges", table);
        check(row.private, "row policies", table);
        check(row.api_closed, "data API grants", table);
      }
    }
    const fields = await query(`
     SELECT c.relname||'.'||a.attname AS name,a.attnotnull AS required,
            pg_catalog.format_type(a.atttypid,a.atttypmod) AS type
     FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON a.attrelid=c.oid
     JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) AND a.attnum>0 AND NOT a.attisdropped`);
    const columns = new Map(fields.map((t) => [t.name, t]));
    for (const col of expected.columns) {
      if (!tables.has(col.table)) continue;
      const row = columns.get(col.name);
      check(row, "column", col.name);
      if (row) {
        check(row.required === col.required, "nullability", col.name);
        check(typeOf(row.type) === col.type, "column type", col.name);
      }
    }
    const keys = await query(`
     SELECT c.relname as parent,i.relname AS name,idx.indisprimary AS pk,idx.indisunique AS uniq,
       a.amname AS method,
       CASE WHEN idx.indpred IS NOT NULL OR idx.indexprs IS NOT NULL THEN pg_catalog.pg_get_indexdef(i.oid) END AS definition,
       ARRAY(SELECT t.attname::text FROM unnest(idx.indkey) WITH ORDINALITY AS k(num,pos)
         JOIN pg_catalog.pg_attribute t ON t.attrelid=c.oid AND t.attnum=k.num ORDER BY k.pos) AS columns
     FROM pg_catalog.pg_index idx JOIN pg_catalog.pg_class c ON idx.indrelid=c.oid
     JOIN pg_catalog.pg_class i ON idx.indexrelid=i.oid
     JOIN pg_catalog.pg_am a ON i.relam=a.oid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) AND idx.indisvalid AND idx.indisready`);
    const indexes = new Map(keys.map((k) => [k.name, k]));
    for (const k of expected.indexes) {
      if (!tables.has(k.table)) continue;
      const v = indexes.get(k.name);
      check(
        v &&
          v.parent === k.table &&
          v.pk === k.primary &&
          v.uniq === k.unique &&
          v.method === k.method &&
          sameOrder(k.order, v.definition) &&
          equal(v.columns, k.columns),
        "index",
        k.name,
      );
    }
    if (tables.has("pipeline_entries")) {
      const {
        rows: [key],
      } = await client.query(inspectDealIndex, [schema]);
      check(key?.valid, "purchase key", "pipeline_entries");
      check(key?.import_default, "import default", "pipeline_entries");
      check(!key?.legacy, "legacy restriction", "pipeline_entries");
    }
    const foreign = await query(`
     SELECT c.relname AS parent, f.conname AS name, target.relname AS target, f.confupdtype AS update, f.confdeltype AS del,
       ARRAY(SELECT t.attname::text FROM unnest(f.conkey) WITH ORDINALITY AS k(num,pos)
         JOIN pg_catalog.pg_attribute t ON t.attrelid=c.oid AND t.attnum=k.num ORDER BY k.pos) AS source,
       ARRAY(SELECT t.attname::text FROM unnest(f.confkey) WITH ORDINALITY AS k(num,pos)
         JOIN pg_catalog.pg_attribute t ON t.attrelid=target.oid AND t.attnum=k.num ORDER BY k.pos) AS dest
     FROM pg_catalog.pg_constraint f JOIN pg_catalog.pg_class c ON f.conrelid=c.oid
     JOIN pg_catalog.pg_class target ON f.confrelid=target.oid
     JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) AND f.contype='f' AND f.convalidated
       AND target.relnamespace=c.relnamespace AND NOT f.condeferrable AND f.confmatchtype='s'`);
    const links = new Map(foreign.map((k) => [k.name, k]));
    for (const fk of expected.links) {
      if (!tables.has(fk.table)) continue;
      const row = links.get(fk.name);
      check(
        row &&
          row.parent === fk.table &&
          row.target === fk.target &&
          row.update === fk.update &&
          row.del === fk.del &&
          equal(row.source, fk.left) &&
          equal(row.dest, fk.right),
        "foreign key",
        fk.name,
      );
    }
    const constraints = await query(`
     SELECT c.relname AS parent, f.conname AS name, pg_catalog.pg_get_expr(f.conbin,f.conrelid) AS expression
     FROM pg_catalog.pg_constraint f JOIN pg_catalog.pg_class c ON f.conrelid=c.oid
     JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) AND f.contype='c' AND f.convalidated`);
    for (const { table, name } of recordChecks)
      check(
        constraints.some(
          (k) => k.parent === table && k.name === name && matchesRecordCheck(name, k.expression),
        ),
        "constraint",
        name,
      );
    const { rows: types } = await client.query(
      `
     SELECT t.typname AS name,array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
     FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace
     JOIN pg_catalog.pg_enum e ON t.oid=e.enumtypid
     WHERE n.nspname=$1 AND t.typname=ANY($2::text[]) GROUP BY t.typname`,
      [schema, expected.enums.map((k) => k.name)],
    );
    for (const type of expected.enums) {
      const row = types.find((t) => t.name === type.name);
      check(row && equal(row.labels, type.labels), "enum", type.name);
    }
    const totals = Object.fromEntries(Object.entries(expected).map(([k, v]) => [k, v.length]));
    return {
      ok: missing.length === 0,
      expected: totals,
      issueCount: missing.length,
      issues: missing.slice(0, 40),
    };
  } finally {
    await client.query("ROLLBACK");
  }
}

async function main() {
  const url = process.env.POSTGRES_PRISMA_URL;
  if (!url || !/^postgres(?:ql)?:\/\//.test(url)) throw Error("Connection required");
  const { pool, schema } = pgConnection(url);
  const client = new Client({ ...pool, connectionTimeoutMillis: 5000, query_timeout: 10000 });
  try {
    await client.connect();
    const report = await verifyStorage(client, schema);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    await client.end();
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error(
      "Could not verify Scalar storage. Check the runtime URL, schema, database access and generated layout.",
    );
    process.exitCode = 2;
  });
}
