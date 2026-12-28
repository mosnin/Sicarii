#!/usr/bin/env node
// `pnpm db:deploy`: bring the database to prisma/schema.prisma without losing
// the pgvector HNSW and mail scheduling indexes.
//
// Prisma cannot describe these indexes, so `prisma db push`
// can remove them and leave workers scanning whole tables. This
// script applies only the remaining changes, then builds the custom indexes
// concurrently so reads and writes can continue.
// Last, it turns on row level security for every table and revokes Supabase's
// Data API roles (scripts/lockdown-sql.mjs), so a new table is never readable
// with the anon key.
//
// It applies additive changes only. A diff that drops a table, column, type or
// schema, truncates, or changes a column's type or nullability is printed and
// refused: review it, run `pnpm db:push` (which asks before losing data), then
// run `pnpm db:deploy` again to put the index back.
//
//   pnpm db:deploy            apply and keep the index
//   pnpm db:deploy --dry-run  print what would run, change nothing

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mailIndexes,queueIndexes,verifyQueueIndexes } from "./mail-indexes.mjs";
import { recordSql } from "./record-constraints.mjs";
import { lockdownSql, tablesFromSchema } from "./lockdown-sql.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INDEX = "memory_chunks_embedding_hnsw_idx";
const CREATE_INDEX = `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${INDEX}" ON "memory_chunks" USING hnsw ("embedding" vector_cosine_ops);`;
const DESTRUCTIVE = /\bDROP\s+(TABLE|COLUMN|TYPE|SCHEMA|EXTENSION)\b|\bTRUNCATE\b|\bALTER\s+COLUMN\b[^;]*\b(TYPE|SET\s+NOT\s+NULL)\b/i;

const prisma = (args, input) =>
  execFileSync("npx", ["prisma", ...args], { cwd: root, encoding: "utf8", input, stdio: [input == null ? "ignore" : "pipe", "pipe", "inherit"] });

/** Keep expression and vector indexes outside Prisma's schema diff. */
export function withoutIndexDrop(sql) {
  for(const name of [INDEX,...Object.keys(mailIndexes)]){
    sql=sql.replace(new RegExp(`(-- DropIndex\\s*\\n)?DROP INDEX (?:"public"\\.)?"${name}";\\s*\\n?`,"g"),"");
  }
  return sql;
}

/** True when the script holds a statement, not only comments and blank lines. */
export function hasStatements(sql) {
  return sql.split("\n").some((line) => line.trim() && !line.trim().startsWith("--"));
}

export function isDestructive(sql) {
  return DESTRUCTIVE.test(sql);
}

/** What runs after the schema: RLS on and the Data API roles revoked, for every model's table. */
export function lockdown() {
  return lockdownSql(tablesFromSchema(readFileSync(path.join(root, "prisma/schema.prisma"), "utf8")));
}

function main() {
  const dryRun = process.argv.includes("--dry-run");
  const diff = withoutIndexDrop(prisma(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"]));
  if (hasStatements(diff) && isDestructive(diff)) {
    process.stdout.write(diff);
    console.error("\nRefused: this change can lose data. Review it, run `pnpm db:push`, then `pnpm db:deploy` to restore the vector index.");
    process.exit(1);
  }
  if (dryRun) {
    process.stdout.write(hasStatements(diff) ? diff : "-- The schema is in sync.\n");
    process.stdout.write(`${CREATE_INDEX}\n`);
    process.stdout.write([...queueIndexes(true),verifyQueueIndexes,""].join("\n"));
    process.stdout.write(recordSql);
    process.stdout.write(lockdown());
    return;
  }
  if (hasStatements(diff)) {
    prisma(["db", "execute", "--stdin"], diff);
    console.log("Schema applied.");
  } else {
    console.log("The schema is in sync.");
  }
  prisma(["db", "execute", "--stdin"], recordSql);
  for(const sql of queueIndexes(true))prisma(["db", "execute", "--stdin"],sql);
  prisma(["db","execute","--stdin"],verifyQueueIndexes);
  prisma(["db", "execute", "--stdin"], CREATE_INDEX);
  console.log(`Index ${INDEX} is in place.`);
  prisma(["db", "execute", "--stdin"], lockdown());
  console.log("Row level security is on and the Data API roles hold no grants.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
