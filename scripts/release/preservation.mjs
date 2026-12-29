#!/usr/bin/env node
// Compare two quiescent restorations of ONE snapshot. Never read a default
// runtime connection or print identifiers, digests, values or driver errors.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { expectedStorage } from "../verify-storage.mjs";

const core = ["users", "contacts", "entities", "pipelines", "pipeline_entries"];
const known = new Set(expectedStorage().tables);
const quoted = (s) => '"' + s.replaceAll('"', '""') + '"';
const table = (name) => '"public".' + quoted(name);
const identityFields = ["workspaceId", "userId", "orgId", "issuer", "accountId"];
const batch = 1024;

// Read-only and RLS-off together make a filtered scan fail instead of
// mistaking two partially visible restores for identical full datasets.
async function openSnapshot(client) {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query(`SET LOCAL row_security = off;
    SET LOCAL search_path = pg_catalog;
    SET LOCAL TIME ZONE 'UTC';
    SET LOCAL datestyle = 'ISO, YMD';
    SET LOCAL intervalstyle = 'iso_8601';
    SET LOCAL extra_float_digits = 3;
    SET LOCAL bytea_output = 'hex';
    SET LOCAL array_nulls = on;
    SET LOCAL statement_timeout = '120s';
    SET LOCAL lock_timeout = '3s';
    SET LOCAL idle_in_transaction_session_timeout = '240s';`);
  const {
    rows: [db],
  } = await client.query(`SELECT current_database() AS name,
      inet_server_addr() AS address, inet_server_port() AS port,
      pg_postmaster_start_time()::text AS deployment,
      current_setting('server_version_num')::int/10000 AS version,
      current_setting('server_encoding') AS encoding,
      current_setting('transaction_read_only') AS readonly`);
  if (db.readonly !== "on" || db.encoding !== "UTF8" || db.version < 14)
    throw Error("Unsupported comparison session.");
  return db;
}

async function layout(client) {
  const { rows } = await client.query(`
    SELECT c.relname AS name, c.relkind AS kind, c.relpersistence AS persistence,
      (c.relhassubclass OR c.relispartition) AS inherited,
      ARRAY(SELECT a.attname::text FROM pg_attribute a
         WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) AS names,
      ARRAY(SELECT format_type(a.atttypid,a.atttypmod) FROM pg_attribute a
         WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) AS types,
      ARRAY(SELECT a.attname::text FROM pg_index i,
         LATERAL unnest(i.indkey) WITH ORDINALITY k(num,pos)
         JOIN pg_attribute a ON a.attnum=k.num
         WHERE i.indrelid=c.oid AND i.indisprimary AND i.indisvalid AND i.indisready
           AND a.attrelid=c.oid AND k.pos<=i.indnkeyatts ORDER BY k.pos) AS keys
    FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
    WHERE n.nspname='public' AND c.relkind IN ('r','p','f','m') ORDER BY c.relname COLLATE "C"`);
  return new Map(rows.map((r) => [r.name, r]));
}

function usable(t) {
  return t.kind === "r" && t.persistence === "p" && !t.inherited && t.keys.length > 0;
}

// PostgreSQL text arrays escape quotes, empty elements, commas and literal
// "NULL" distinctly from SQL nulls. Pin formatting above. Digest on the
// server, sort the fixed-size keys and fetch only two small batches at once.
function fingerprint(columns) {
  if (!columns.length) return "NULL::bytea";
  const fields = columns.map((name) => quoted(name) + "::text").join(",");
  return `sha256(convert_to(ARRAY[${fields}]::text, 'UTF8'))`;
}

async function* stream(db, source) {
  const ownership = identityFields.filter((k) => source.names.includes(k));
  await db.query(`DECLARE scalar_preservation NO SCROLL CURSOR FOR
    SELECT ${fingerprint(source.keys)} AS k, ${fingerprint(source.names)} AS content,
      ${fingerprint(ownership)} AS owner FROM ${table(source.name)} ORDER BY 1`);
  try {
    for (;;) {
      const { rows } = await db.query("FETCH FORWARD " + batch + " FROM scalar_preservation");
      yield* rows;
      if (rows.length < batch) break;
    }
  } finally {
    await db.query("CLOSE scalar_preservation");
  }
}

export async function compareStreams(before, after) {
  const progress = { baseline: 0, candidate: 0, added: 0, missing: 0, changed: 0, reassigned: 0 };
  let a = await before.next(),
    b = await after.next();
  while (!a.done || !b.done) {
    const order = a.done ? 1 : b.done ? -1 : Buffer.compare(a.value.k, b.value.k);
    if (order < 0) progress.missing++;
    else if (order > 0) progress.added++;
    else {
      if (!a.value.content.equals(b.value.content)) progress.changed++;
      if (a.value.owner && !a.value.owner.equals(b.value.owner)) progress.reassigned++;
    }
    if (order <= 0) {
      progress.baseline++;
      a = await before.next();
    }
    if (order >= 0) {
      progress.candidate++;
      b = await after.next();
    }
  }
  return progress;
}

export async function compareRestores(before, after) {
  if (before === after) throw Error("Two independent restores are required.");
  try {
    const a = await openSnapshot(before),
      b = await openSnapshot(after);
    if (
      a.version !== b.version ||
      (a.name === b.name && a.address === b.address && a.port === b.port && a.deployment === b.deployment)
    )
      throw Error("Use distinct databases on the same PostgreSQL major version.");
    const original = await layout(before),
      current = await layout(after);
    const problems = [];
    const issue = (name, reason, counts = {}) =>
      problems.push({ table: known.has(name) ? name : "unmapped", reason, ...counts });
    const total = { baseline: 0, candidate: 0, added: 0, missing: 0, changed: 0, reassigned: 0 };
    let checked = 0;
    for (const name of core) if (!original.has(name)) issue(name, "baseline incomplete");
    for (const [name, source] of original) {
      const target = current.get(name);
      if (!target) {
        issue(name, "missing table");
        continue;
      }
      if (!usable(source) || !usable(target)) {
        issue(name, "unsupported layout");
        continue;
      }
      if (JSON.stringify(source.keys) !== JSON.stringify(target.keys)) {
        issue(name, "primary key changed");
        continue;
      }
      if (source.names.some((c, i) => target.types[target.names.indexOf(c)] !== source.types[i])) {
        issue(name, "legacy column missing or changed");
        continue;
      }
      const counts = await compareStreams(stream(before, source), stream(after, source));
      checked++;
      for (const field of Object.keys(total)) total[field] += counts[field];
      if (counts.added || counts.missing || counts.changed || counts.reassigned)
        issue(name, "row differences", counts);
      if (name === "users" && !counts.baseline) issue(name, "empty baseline");
    }
    for (const [name, t] of current) {
      if (original.has(name)) continue;
      if (!usable(t) || !known.has(name)) issue(name, "unreviewed new table");
      else if ((await after.query("SELECT 1 FROM " + table(name) + " LIMIT 1")).rowCount)
        issue(name, "unexpected data in new table");
    }
    return {
      schema: "scalar.preservation.v1",
      ok: problems.length === 0,
      postgres: a.version,
      baselineTables: original.size,
      candidateTables: current.size,
      checked,
      rows: total,
      issueCount: problems.length,
      issues: problems.slice(0, 40),
    };
  } finally {
    const results = await Promise.allSettled([before.query("ROLLBACK"), after.query("ROLLBACK")]);
    if (results.some((r) => r.status === "rejected")) throw Error("Snapshot cleanup failed.");
  }
}

export function restoreOptions(value) {
  if (!value) throw Error("Missing isolated database.");
  const parsed = new URL(value);
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(parsed.hostname);
  if (
    !["postgresql:", "postgres:"].includes(parsed.protocol) ||
    !parsed.hostname ||
    !parsed.username ||
    !/^\/[^/]+$/.test(parsed.pathname) ||
    parsed.hash ||
    [...parsed.searchParams.keys()].some((key) => key !== "sslmode") ||
    parsed.searchParams.getAll("sslmode").length > 1 ||
    (!local && parsed.searchParams.get("sslmode") !== "verify-full")
  )
    throw Error("Use a direct restore connection. Remote sessions require verified TLS.");
  return {
    connectionString: value,
    application_name: "scalar_restore_check",
    connectionTimeoutMillis: 8000,
    query_timeout: 135000,
    options: "-c default_transaction_read_only=on",
  };
}

async function main() {
  if (process.argv.length !== 2) throw Error("Use environment variables only.");
  const before = new Client(restoreOptions(process.env.SCALAR_BASELINE_RESTORE_URL));
  const after = new Client(restoreOptions(process.env.SCALAR_CANDIDATE_RESTORE_URL));
  try {
    await before.connect();
    await after.connect();
    const report = await compareRestores(before, after);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    await Promise.allSettled([before.end(), after.end()]);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error(
      "Restore comparison did not complete. Check isolated URLs, distinct restores, server versions, complete row access and timeouts.",
    );
    process.exitCode = 2;
  });
}
