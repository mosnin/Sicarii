#!/usr/bin/env node
// Regenerates prisma/supabase-setup.sql from prisma/schema.prisma, so the
// hand-run Supabase script can never drift from the schema again.
//
//   node scripts/supabase-sql.mjs          write the file
//   node scripts/supabase-sql.mjs --check  exit 1 when the file is stale
//
// Prisma writes the DDL (`prisma migrate diff --from-empty`); this script only
// makes it safe to re-run: types, tables, indexes and foreign keys are guarded,
// and every column a populated table can take without a backfill is added with
// ADD COLUMN IF NOT EXISTS, so a database built from an older copy of this file
// catches up. Columns that are NOT NULL without a default cannot be added to a
// table that has rows; for those, run `pnpm db:push` against the database.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { queueIndexes,verifyQueueIndexes } from "./mail-indexes.mjs";
import { recordSql } from "./record-constraints.mjs";
import { lockdownSql, tablesFromSchema } from "./lockdown-sql.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(root, "prisma/supabase-setup.sql");

const ddl = execFileSync(
  "npx",
  ["prisma", "migrate", "diff", "--from-empty", "--to-schema", "prisma/schema.prisma", "--script"],
  {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // The diff never connects, but Prisma 7's schema engine refuses to start
    // without a datasource. A placeholder keeps the script runnable offline.
    env: { ...process.env, POSTGRES_URL_NON_POOLING: process.env.POSTGRES_URL_NON_POOLING ?? "postgresql://offline@localhost:5432/scalar" },
  },
);

const guard = (stmt) => `DO $$ BEGIN\n  ${stmt.trim().replace(/\n/g, "\n  ")}\nEXCEPTION WHEN duplicate_object THEN null; END $$;`;

// Split into statements, keeping Prisma's "-- CreateTable" style comments.
const statements = ddl
  .split(/;\s*\n/)
  .map((s) => s.trim())
  .filter(Boolean);

// Types and tables first, then the column catch-up, then indexes and foreign
// keys: an index on a column an older database lacks must come after the column.
const out = [];
const later = [];
const catchUp = [];
for (const raw of statements) {
  const lines = raw.split("\n");
  const comments = lines.filter((l) => l.startsWith("--"));
  const stmt = lines.filter((l) => !l.startsWith("--")).join("\n").trim();
  if (!stmt) continue;
  const into = /^CREATE (UNIQUE )?INDEX "/.test(stmt) || /^ALTER TABLE /.test(stmt) ? later : out;
  into.push(...comments);
  if (/^CREATE TYPE /.test(stmt)) out.push(guard(`${stmt};`));
  else if (/^CREATE TABLE "/.test(stmt)) {
    out.push(`${stmt.replace(/^CREATE TABLE "/, 'CREATE TABLE IF NOT EXISTS "')};`);
    const table = /^CREATE TABLE "([^"]+)"/.exec(stmt)[1];
    for (const line of stmt.split("\n").slice(1)) {
      const col = /^\s+("[^"]+") (.+?),?$/.exec(line);
      if (!col || line.trim().startsWith("CONSTRAINT")) continue;
      const def = col[2];
      const backfillable = !/NOT NULL/.test(def) || /DEFAULT/.test(def);
      if (backfillable) catchUp.push(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS ${col[1]} ${def};`);
    }
  } else if (/^CREATE (UNIQUE )?INDEX "/.test(stmt)) later.push(`${stmt.replace(/^CREATE (UNIQUE )?INDEX "/, (m, u) => `CREATE ${u ?? ""}INDEX IF NOT EXISTS "`)};`);
  else if (/^ALTER TABLE "[^"]+" ADD CONSTRAINT/.test(stmt)) later.push(guard(`${stmt};`));
  else out.push(`${stmt};`);
  into.push("");
}

const header = `-- Scalar: complete Supabase/Postgres schema.
-- GENERATED from prisma/schema.prisma by scripts/supabase-sql.mjs. Do not edit
-- by hand: change the schema, then run \`node scripts/supabase-sql.mjs\`.
-- tests/supabase-sql.test.ts fails when this file and the schema disagree.
--
-- Run it in the Supabase SQL Editor. On a fresh database it builds everything;
-- re-running it is safe, and on a database built from an older copy it adds the
-- tables, indexes, foreign keys and backfillable columns that are missing.
-- Columns that are NOT NULL without a default need \`pnpm db:push\` instead.
-- It ends by locking every table away from Supabase's Data API roles
-- (scripts/lockdown-sql.mjs).
-- The app generates row ids (uuid) and updatedAt itself, as Prisma expects.

-- gen_random_uuid() lives here (only for rows inserted by hand).
CREATE EXTENSION IF NOT EXISTS pgcrypto;
`;

const middle = `-- Columns added to tables after they were first created: a no-op on a fresh
-- database, the catch-up on an older one.
${catchUp.join("\n")}
`;

const tail = `-- The replacement unique index above keeps imported entries idempotent.
-- Drop the old pair restriction only after the replacement has been installed.
DROP INDEX IF EXISTS "pipeline_entries_pipelineId_contactId_key";

-- Vector similarity index for memory recall. Without it every agent turn scans
-- the user's memory_chunks sequentially. Raw pgvector SQL, not in schema.prisma:
-- a plain \`prisma db push\` drops it, \`pnpm db:deploy\` keeps it. HNSW over
-- ivfflat: better recall, no list tuning, and it holds up under inserts.
-- recallMemory() orders by the cosine operator, hence vector_cosine_ops.
CREATE INDEX IF NOT EXISTS "memory_chunks_embedding_hnsw_idx"
  ON "memory_chunks" USING hnsw ("embedding" vector_cosine_ops);
`;

const tidy = (lines) => lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
const tables = tablesFromSchema(readFileSync(path.join(root, "prisma/schema.prisma"), "utf8"));
const next = `${header}\n${tidy(out)}\n\n${middle}\n${tidy(later)}\n\n${tail}\n${queueIndexes().join("\n")}\n${verifyQueueIndexes}\n${recordSql}\n${lockdownSql(tables)}`;

if (process.argv.includes("--check")) {
  const current = readFileSync(target, "utf8");
  if (current !== next) {
    console.error("prisma/supabase-setup.sql is stale: run node scripts/supabase-sql.mjs");
    process.exit(1);
  }
  console.log("prisma/supabase-setup.sql matches the schema");
} else {
  writeFileSync(target, next);
  console.log(`wrote ${path.relative(root, target)}`);
}
