#!/usr/bin/env node
// A disposable, loopback-only rehearsal. Never supply a database URL.
// Every database lives in an ephemeral Postgres container owned by this run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { compareRestores } from "./preservation.mjs";
import { verifyStorage } from "../verify-storage.mjs";
import { inspectDealIndex } from "../opportunity-index.mjs";
import { measurements, options, workloads } from "./scale.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const image =
  "pgvector/pgvector:0.8.1-pg17-bookworm@sha256:3e8b3adfd27b5707128f60956f62a793c3c9326ea8cfaf0eab7adccb5d700b21";
const commit = "2e2b421746d01d1c4ada6f3beee65a6ee8681e10";
const hash = "be3b695380df99f049645d541db0b37d3abef19246078d9681240b2fdac97552";
const nonce = randomUUID();
const password = randomBytes(24).toString("hex");
const admin = randomBytes(24).toString("hex");
const port = 55488;
const host = "127.0.0.1";
const release = "scalar_test",
  source = "scalar_original",
  rollback = "scalar_restore";
const url = `postgresql://scalar@${host}:${port}/${release}`;
const environment = {
  ...Object.fromEntries(
    ["PATH", "HOME", "USER", "TMPDIR", "LANG", "CI", "SCALAR_GLOVE_SOURCE"]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  ),
  NEXT_TELEMETRY_DISABLED: "1",
  MCPJAM_TELEMETRY_DISABLED: "1",
  DO_NOT_TRACK: "1",
  npm_config_offline: "true",
  SCALAR_LOCAL_FIXTURE: "1",
  SCALAR_TEST_DB: "1",
  SCALAR_MEASURE_OPERATIONS: "1",
  SCALAR_MEASURE_CONNECTORS: "1",
  PGPASSWORD: password,
  POSTGRES_PRISMA_URL: url,
  SCALAR_LIVE_POSTGRES_URL: url,
  POSTGRES_URL_NON_POOLING: url.replace("scalar@", "scalar:" + password + "@"),
};
let container;
function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd: root,
    timeout: 300000,
    maxBuffer: 12 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0) {
    const output = [result.stderr, result.stdout]
      .join("\n")
      .replaceAll(password, "[fixture]")
      .replaceAll(admin, "[fixture]");
    // Do not print connection strings or command arguments.
    console.error(output.replace(/postgres(?:ql)?:\/\/\S+/gi, "[database]").slice(-1800));
    throw Error("Fixture command failed: " + cmd);
  }
  return result.stdout;
}
const inside = (args, input) => run("docker", ["exec", "-i", container, ...args], { input });
const sql = (database, input, user = "postgres") =>
  inside(["psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", database, "-q"], input);
const deploy = (...args) => run(process.execPath, ["scripts/db-deploy.mjs", ...args], { env: environment });
const log = (name, values) => console.log(name, JSON.stringify(values));

function prepare(database) {
  sql(
    "postgres",
    `CREATE DATABASE ${database} OWNER scalar;
    ALTER DATABASE ${database} SET scalar.fixture_nonce = '${nonce}';`,
  );
  sql(
    database,
    `CREATE EXTENSION vector; CREATE EXTENSION pgcrypto;
    ALTER SCHEMA public OWNER TO scalar;
    ALTER DEFAULT PRIVILEGES FOR ROLE scalar IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated;`,
  );
}
function restore(database) {
  prepare(database);
  inside([
    "pg_restore",
    "-U",
    "scalar",
    "--no-owner",
    "--no-comments",
    "--single-transaction",
    "-d",
    database,
    "/tmp/test.dump",
  ]);
}

async function withDatabase(database, fn, expectedPort = port) {
  const db = new Client({
    host,
    port: expectedPort,
    database,
    user: "scalar",
    password,
    connectionTimeoutMillis: 5000,
  });
  try {
    await db.connect();
    assert.equal(
      (await db.query("SELECT current_setting('scalar.fixture_nonce',true) AS token")).rows[0]?.token,
      nonce,
    );
    return await fn(db);
  } finally {
    await db.end();
  }
}
async function verifyCopy(a, b) {
  const report = await compareRestores(a, b);
  log("Preserved", report);
  assert.equal(report.ok, true);
  assert.equal(report.checked, 49);
  assert.ok(report.rows.baseline > 4097);
  assert.equal(report.rows.baseline, report.rows.candidate);
}
async function drift(a, b) {
  sql(
    release,
    `UPDATE pipeline_entries SET amount=amount+1 WHERE id='sale';
    UPDATE contacts SET "userId"='owner-2' WHERE id='buyer-2';
    UPDATE contacts SET phone='NULL' WHERE id='buyer-3';
    DELETE FROM contact_emails WHERE id='history';
    INSERT INTO contact_emails(id,"contactId",direction) VALUES('different','buyer-2','INBOUND');`,
    "scalar",
  );
  const changed = await compareRestores(a, b);
  assert.equal(changed.ok, false);
  assert.deepEqual(changed.rows, {
    baseline: changed.rows.baseline,
    candidate: changed.rows.baseline,
    added: 1,
    missing: 1,
    changed: 3,
    reassigned: 1,
  });
  assert.equal(changed.issueCount, 3);
  assert.doesNotMatch(JSON.stringify(changed), /buyer-|owner-|@example|different|125099/);
  log("Drift detected", changed.rows);

  // Deliberate schema drift on the disposable copy only. Keep the names
  // consistent while changing behavior, then check the actual catalog.
  sql(
    release,
    `GRANT SELECT (amount) ON pipeline_entries TO anon;
    CREATE POLICY fixture ON pipelines USING (false);
    ALTER TABLE entities FORCE ROW LEVEL SECURITY;
    ALTER TABLE pipeline_entries DROP CONSTRAINT "pipeline_entries_contactId_fkey";
    ALTER TABLE pipeline_entries ADD CONSTRAINT "pipeline_entries_contactId_fkey"
      FOREIGN KEY ("contactId") REFERENCES contacts(id) ON DELETE RESTRICT ON UPDATE CASCADE;
    ALTER TABLE scalar_crm_views DROP CONSTRAINT scalar_crm_view_visibility_v1;
    ALTER TABLE scalar_crm_views ADD CONSTRAINT scalar_crm_view_visibility_v1 CHECK(true);`,
    "scalar",
  );
  const layout = await verifyStorage(b);
  const expected = ["data API grants", "row policies", "runtime privileges", "foreign key", "constraint"];
  log("Schema drift", layout.issues);
  assert.deepEqual(layout.issues.map((v) => v.type).sort(), expected.sort());
}

function suite() {
  const tests = readdirSync(root + "tests")
    .filter((file) => {
      if (!file.endsWith(".test.ts") || workloads.some((w) => file === w.name + ".test.ts")) return false;
      const body = readFileSync(root + "tests/" + file, "utf8");
      return (
        /SCALAR_LOCAL_FIXTURE|SCALAR_TEST_DB/.test(body) &&
        (!body.includes("SCALAR_GLOVE_SOURCE") || environment.SCALAR_GLOVE_SOURCE)
      );
    })
    .map((f) => "tests/" + f);
  console.log("Checking PostgreSQL workflows on a fresh installation.");
  const output = run(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--maxWorkers=1",
      "--testTimeout=45000",
      "--hookTimeout=30000",
      "--reporter=json",
      ...tests,
    ],
    { env: environment, timeout: 600000 },
  );
  const results = JSON.parse(output);
  log("Database tests", {
    files: tests.length,
    passed: results.numPassedTests,
    skipped: results.numPendingTests,
  });
  assert.ok(results.numPassedTests > 100);
  assert.equal(results.numFailedTests, 0);
  assert.equal(results.numPendingTests, 0);
}

async function cleanTarget(expectedPort) {
  // All DDL runs inside the disposable container by ID. Verify the exact
  // loopback endpoint and nonce before the test process sees its database.
  sql("postgres", "DROP DATABASE scalar_test;");
  prepare(release);
  sql(release, readFileSync(root + "prisma/supabase-setup.sql", "utf8"), "scalar");
  await withDatabase(
    release,
    async (db) => {
      assert.equal((await verifyStorage(db)).ok, true);
      assert.equal((await db.query("select count(*)::int as n from users")).rows[0].n, 0);
    },
    expectedPort,
  );
}

async function scale() {
  for (const workload of workloads) {
    await cleanTarget(workload.port);
    const local = `postgresql://scalar@${host}:${workload.port}/${release}`;
    const env = {
      ...environment,
      ...workload.env,
      POSTGRES_PRISMA_URL: local,
      SCALAR_LIVE_POSTGRES_URL: local,
      POSTGRES_URL_NON_POOLING: local.replace("scalar@", "scalar:" + password + "@"),
    };
    console.log("Checking " + workload.name + " on an empty database.");
    const output = run(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--maxWorkers=1",
        "--reporter=verbose",
        "--no-color",
        "tests/" + workload.name + ".test.ts",
      ],
      { env, timeout: 360000 },
    );
    for (const { marker, data } of measurements(workload, output)) log(marker, data);
  }
  log("Scale rehearsal", { workloads: workloads.length, synthetic: true });
}

async function rehearsal() {
  const flags = options(process.argv.slice(2));
  const ports = [port, ...(flags.scale ? workloads.map((w) => w.port) : [])];
  const base = run("git", ["show", commit + ":prisma/supabase-setup.sql"]);
  assert.equal(createHash("sha256").update(base).digest("hex"), hash);
  container = run(
    "docker",
    [
      "run",
      "--detach",
      "--rm",
      "--name",
      "scalar-upgrade-" + nonce,
      "--tmpfs",
      "/var/lib/postgresql/data:rw,size=" + (flags.scale ? "3584m" : "1700m"),
      "--shm-size=192m",
      "--env",
      "POSTGRES_PASSWORD",
      ...ports.flatMap((p) => ["--publish", host + ":" + p + ":5432"]),
      image,
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: admin } },
  ).trim();
  assert.match(container, /^[a-f0-9]{64}$/);
  inside([
    "sh",
    "-ec",
    "for n in $(seq 1 60); do pg_isready -h 127.0.0.1 -U postgres >/dev/null && exit 0; sleep 1; done; exit 1",
  ]);
  sql(
    "postgres",
    `CREATE ROLE scalar LOGIN PASSWORD '${password}'; CREATE ROLE anon; CREATE ROLE authenticated;`,
  );
  prepare(source);
  sql(source, base, "scalar");
  sql(source, readFileSync(new URL("./sample.sql", import.meta.url), "utf8"), "scalar");
  inside(["pg_dump", "-U", "scalar", "--format=custom", "--no-owner", "-f", "/tmp/test.dump", source]);
  restore(release);
  await withDatabase(source, async (a) =>
    withDatabase(release, async (b) => {
      const key = async () => (await b.query(inspectDealIndex, ["public"])).rows[0];
      const preview = deploy("--stage", "--dry-run");
      assert.ok(preview.includes("CREATE UNIQUE INDEX CONCURRENTLY"));
      assert.doesNotMatch(preview, /DROP INDEX/);
      assert.equal((await key()).legacy, true);
      await verifyCopy(a, b);
      deploy("--stage");
      assert.deepEqual(await key(), { valid: true, legacy: true, original: true, import_default: true });
      const staged = await verifyStorage(b);
      assert.deepEqual(staged.issues, [{ type: "legacy restriction", name: "pipeline_entries" }]);
      await verifyCopy(a, b);
      deploy();
      assert.equal((await key()).legacy, false);
      const result = await verifyStorage(b);
      log("Runtime storage", result);
      assert.equal(result.ok, true);
      assert.match(deploy("--dry-run"), /schema is in sync/);
      await verifyCopy(a, b);
      const cli = run(process.execPath, ["--no-warnings", "scripts/release/preservation.mjs"], {
        env: {
          ...environment,
          SCALAR_BASELINE_RESTORE_URL: environment.POSTGRES_URL_NON_POOLING.replace(/scalar_test$/, source),
          SCALAR_CANDIDATE_RESTORE_URL: environment.POSTGRES_URL_NON_POOLING,
        },
      });
      assert.equal(JSON.parse(cli).ok, true);
      await assert.rejects(() => withDatabase(source, (c) => compareRestores(a, c)), /distinct/);
      await drift(a, b);
      restore(rollback);
      await withDatabase(rollback, (c) => verifyCopy(a, c));
      log("Restored", { baseline: commit, independentRestore: true, realCustomers: false });
    }),
  );
  if (flags.suite) {
    await cleanTarget(port);
    suite();
  }
  if (flags.scale) await scale();
}

try {
  await rehearsal();
} catch (error) {
  const message = String(error?.message ?? "")
    .replaceAll(password, "[fixture]")
    .replaceAll(admin, "[fixture]");
  console.error(
    "Rehearsal failed.",
    message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[database]").slice(0, 700),
  );
  process.exitCode = 1;
} finally {
  if (container && /^[a-f0-9]{64}$/.test(container)) run("docker", ["rm", "--force", container]);
}
