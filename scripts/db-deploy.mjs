#!/usr/bin/env node
// `pnpm db:deploy`: bring the database to prisma/schema.prisma without losing
// the pgvector HNSW and mail scheduling indexes.
//
// Prisma cannot describe these indexes, so `prisma db push`
// can remove them and leave workers scanning whole tables. This
// script applies only the remaining changes, then builds the custom indexes
// concurrently so reads and writes can continue.
// The schema transaction also revokes Supabase Data API privileges.
//
// Known expression and vector indexes stay out of Prisma's diff. Hold other removals
// for review. Install new objects under the data access policy in one
// transaction. The former deal index remains until the new key passes.
//
//   pnpm db:deploy --dry-run  print the SQL plan
//   pnpm db:deploy --stage    keep the old purchase restriction
//   pnpm db:deploy            finish the verified purchase key change

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mailIndexes, queueIndexes, verifyQueueIndexes } from "./mail-indexes.mjs";
import { buildDealIndex, deferDealIndex, finishDealIndex } from "./opportunity-index.mjs";
import { recordSql } from "./record-constraints.mjs";
import { lockdownSql, tablesFromSchema } from "./lockdown-sql.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INDEX = "memory_chunks_embedding_hnsw_idx";
const CREATE_INDEX = `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${INDEX}" ON "memory_chunks" USING hnsw ("embedding" vector_cosine_ops);`;
// The input is a generated Prisma diff only, never handwritten SQL.
const DESTRUCTIVE =
  /\b(?:DROP|TRUNCATE|RENAME|UPDATE\s+["\w]+\s+SET|DELETE\s+FROM|ALTER\s+COLUMN|DISABLE\s+ROW|ALTER\s+CONSTRAINT)\b/i;

const prisma = (args, input) =>
  execFileSync("npx", ["prisma", ...args], {
    cwd: root,
    encoding: "utf8",
    input,
    stdio: [input == null ? "ignore" : "pipe", "pipe", "inherit"],
  });

/** Keep expression and vector indexes outside Prisma's schema diff. */
export function withoutIndexDrop(sql) {
  for (const name of [INDEX, ...Object.keys(mailIndexes)]) {
    sql = sql.replace(
      new RegExp(`(-- DropIndex\\s*\\n)?DROP INDEX (?:"public"\\.)?"${name}";\\s*\\n?`, "g"),
      "",
    );
  }
  return sql;
}

/** True when the script holds a statement, not only comments and blank lines. */
export function hasStatements(sql) {
  return sql.split("\n").some((line) => line.trim() && !line.trim().startsWith("--"));
}

export function isDestructive(sql) {
  return DESTRUCTIVE.test(sql.replace(/^\s*--.*$/gm, ""));
}

/** Apply RLS and revoke Data API privileges before committing the schema. */
export function lockdown() {
  return lockdownSql(tablesFromSchema(readFileSync(path.join(root, "prisma/schema.prisma"), "utf8")));
}

// The schema and RLS must commit together even on a host that grants
// Data API roles access by default. Concurrent indexes run separately.
export function planUpgrade(raw, stage = false) {
  const schema = deferDealIndex(withoutIndexDrop(raw));
  if (isDestructive(schema))
    throw new Error(
      "Plan contains a removal or incompatible change. Review the Prisma diff on an isolated restore.",
    );
  const objects = hasStatements(schema) ? schema : "-- The schema is in sync.";
  return [
    [
      "Schema and row access",
      ["BEGIN;", "SET LOCAL lock_timeout = '3s';", objects, lockdown(), "COMMIT;"].join("\n"),
    ],
    ["Record constraints", recordSql],
    ...queueIndexes(true).map((query) => ["Queue index", query]),
    ["Queue index availability", verifyQueueIndexes],
    ["Memory index", CREATE_INDEX],
    ["Opportunity index", buildDealIndex],
    [stage ? "Staged purchase keys" : "Purchase key verification and cutover", finishDealIndex(stage)],
  ];
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--stage", "--dry-run"].includes(arg))) {
    console.error("Usage: pnpm db:deploy [--stage] [--dry-run]");
    process.exitCode = 2;
    return;
  }
  const raw = prisma([
    "migrate",
    "diff",
    "--from-config-datasource",
    "--to-schema",
    "prisma/schema.prisma",
    "--script",
  ]);
  const plan = planUpgrade(raw, args.includes("--stage"));
  for (const [name, sql] of plan) {
    if (args.includes("--dry-run")) {
      process.stdout.write(`-- ${name}\n${sql}\n`);
      continue;
    }
    prisma(["db", "execute", "--stdin"], sql);
    console.log(name + " checked.");
  }
  if (!args.includes("--dry-run"))
    console.log(
      args.includes("--stage")
        ? "Staged. Inspect the existing restriction before cutover."
        : "Run pnpm db:verify on the runtime connection.",
    );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
