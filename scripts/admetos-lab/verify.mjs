// Start a private Postgres, run the actual Admetos components against a built
// Scalar, then remove the generated test and database. No external mail or calls.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, existsSync, rmSync, copyFileSync, readFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { Client } from "pg";
import { verifyStorage } from "../verify-storage.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, "../..");
if (
  [".env", ".env.local", ".env.production", ".env.production.local"].some((name) =>
    existsSync(join(source, name)),
  )
) {
  throw new Error("Use a checkout without environment files for the isolated lab.");
}
const platform = resolve(process.argv[2] || join(source, "../Admetos/platform"));
const marketer = process.argv[3] ? resolve(process.argv[3]) : null;
const e2e = join(platform, "e2e");
const pg = process.env.SCALAR_PG_BIN ?? execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
const vitest = join(platform, "node_modules/.bin/vitest");
if (!existsSync(vitest) || !existsSync(join(source, ".next/BUILD_ID"))) {
  throw new Error("Install Admetos platform dependencies and build Scalar first.");
}
const dir = mkdtempSync(join(os.tmpdir(), "scalar-lab-"));
const fixture = mkdtempSync(join(e2e, "test", "scalar-lab-"));
const db = join(dir, "data");
const ctl = (...args) => execFileSync(join(pg, "pg_ctl"), ["-D", db, ...args], { stdio: "inherit" });
let started = false;
try {
  execFileSync(
    join(pg, "initdb"),
    ["-D", db, "-U", "scalar", "-A", "trust", "--no-sync", "-E", "UTF8", "--locale=C"],
    { stdio: "ignore" },
  );
  ctl("-l", join(dir, "db.log"), "-o", "-p 54213 -h '' -k " + dir, "-w", "start");
  started = true;
  const client = new Client({ host: dir, port: 54213, database: "postgres", user: "scalar" });
  await client.connect();
  const handoff = {};
  try {
    if (marketer) {
      const python = join(marketer, ".venv", "bin", "python");
      if (!existsSync(python) || existsSync(join(marketer, ".env")))
        throw new Error("Use a clean Marketer checkout with a dev virtualenv and no .env");
      await client.query("CREATE DATABASE marketer_lab");
      const dsn = "postgresql://scalar@/marketer_lab?host=" + encodeURIComponent(dir) + "&port=54213";
      execFileSync(python, ["scripts/migrate.py", "up"], {
        cwd: marketer,
        stdio: "inherit",
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          TMPDIR: dir,
          PYTHONDONTWRITEBYTECODE: "1",
          MARKETER_DATABASE_URL: dsn,
          MARKETER_DATABASE_DIRECT_URL: dsn,
        },
      });
      handoff.SCALAR_LAB_MARKETER = marketer;
      handoff.MARKETER_DATABASE_URL = dsn;
    }
    await client.query(readFileSync(join(source, "prisma/supabase-setup.sql"), "utf8"));
    const storage = await verifyStorage(client);
    if (!storage.ok) throw new Error("Scalar database layout differs from this release.");
    console.log("LAB storage", JSON.stringify(storage.expected));
  } finally {
    await client.end();
  }
  if (process.env.SCALAR_LAB_TOKENIZER)
    handoff.SCALAR_LAB_TOKENIZER = createRequire(import.meta.url).resolve(
      resolve(process.env.SCALAR_LAB_TOKENIZER),
    );
  if (process.env.SCALAR_LAB_MOUNT === "1") handoff.SCALAR_LAB_MOUNT = "1";
  if(process.env.SCALAR_LAB_FILTER==="1")handoff.SCALAR_LAB_FILTER="1";
  if(process.env.SCALAR_LAB_REQUIRE_READS==="1")handoff.SCALAR_LAB_REQUIRE_READS="1";
  if(process.env.SCALAR_LAB_POGGLE)
    handoff.SCALAR_LAB_POGGLE=resolve(process.env.SCALAR_LAB_POGGLE,"sdk/products.mjs");
  if (process.env.SCALAR_LAB_CHROMIUM) {
    handoff.SCALAR_LAB_CHROMIUM = resolve(process.env.SCALAR_LAB_CHROMIUM);
    handoff.SCALAR_LAB_PLAYWRIGHT = createRequire(import.meta.url).resolve("playwright");
    if (process.env.SCALAR_LAB_SCREENS) handoff.SCALAR_LAB_SCREENS = resolve(process.env.SCALAR_LAB_SCREENS);
  }
  if (process.env.SCALAR_TELLME_SOURCE) {
    // This module is a pure event builder. It has no runtime dependencies or
    // connection to the respondent database. Only use a reviewed local source.
    const builder = resolve(process.env.SCALAR_TELLME_SOURCE, "convex/lib/admetosObjects.ts");
    const output = join(fixture, "tellme.ts");
    copyFileSync(builder, output);
    handoff.SCALAR_LAB_TELLME = output;
  }
  const dest = join(fixture, "scalar.test.ts");
  copyFileSync(join(here, "scenario.mjs"), dest);
  copyFileSync(join(here, "sdr.mjs"), join(fixture,"sdr.mjs"));
  copyFileSync(join(here,"review.mjs"),join(fixture,"review.mjs"));
  copyFileSync(join(here,"connector.mjs"),join(fixture,"connector.mjs"));
  copyFileSync(join(here, "outcomes.mjs"), join(fixture,"outcomes.mjs"));
  copyFileSync(join(here, "workbook.mjs"), join(fixture,"workbook.mjs"));
  copyFileSync(join(here, "treg.mjs"), join(fixture, "treg.mjs"));
  copyFileSync(join(source,"plugins/scalar/discovery.mjs"),join(fixture,"discovery.mjs"));
  copyFileSync(join(source,"plugins/scalar/conditional-reads.mjs"),join(fixture,"conditional-reads.mjs"));
  copyFileSync(join(here, "mail.mjs"), join(fixture, "mail.mjs"));
  const test = spawnSync(
    vitest,
    ["run", dest, "--testTimeout=600000", "--hookTimeout=30000", "--reporter=verbose"],
    {
      cwd: e2e,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        TMPDIR: dir,
        LANG: "C.UTF-8",
        NEXT_TELEMETRY_DISABLED: "1",
        DO_NOT_TRACK: "1",
        MCPJAM_TELEMETRY_DISABLED: "1",
        ...handoff,
        SCALAR_LAB_ROOT: source,
        SCALAR_LAB_ACCOUNTS: join(platform, "apps/accounts"),
        SCALAR_LAB_DB: dir,
      },
      stdio: "inherit",
    },
  );
  if (test.status !== 0) process.exitCode = 1;
  else if (handoff.SCALAR_LAB_CHROMIUM) {
    // Prove the two reviewed IDs and the canonical Admetos edge were
    // committed together. Never print contact or CRM identifiers.
    const verify = new Client({ host: dir, port: 54213, database: "postgres", user: "scalar" });
    await verify.connect();
    try {
      const { rows } = await verify.query(`
        SELECT count(*)::int AS relationships
        FROM contacts c
        JOIN entities e ON e.id=c."entityId" AND e."userId"=c."userId"
        JOIN scalar_research_imports p ON p."contactId"=c.id AND p."companyId"=e.id
        JOIN scalar_account_imports a ON a."entityId"=e.id AND a."requestId"=p."companyRequestId"
        JOIN scalar_research_requests firm ON firm.id=a."requestId" AND firm."userId"=c."userId"
        JOIN scalar_research_requests person ON person.id=p."requestId" AND person."userId"=c."userId"
        JOIN admetos_outbox b ON b."orgId"=firm."orgId"
        WHERE c.email='jordan@acme.test' AND e.domain='acme.test'
          AND firm."orgId"=person."orgId" AND person.operation='treg.people.email.find'
          AND firm.operation='treg.companies.enrich'
          AND b.envelope->>'subject'=CONCAT('urn:admetos:scalar:contact:',c.id)
          AND b.envelope#>>'{data,links,0,rel}'='part_of'
          AND b.envelope#>>'{data,links,0,urn}'=CONCAT('urn:admetos:scalar:company:',e.id)
          AND NOT EXISTS (SELECT 1 FROM campaign_enrollments x WHERE x."contactId"=c.id)`);
      if (rows[0]?.relationships !== 1)
        throw new Error("Expected one reviewed company relationship without enrollment.");
      console.log(
        "LAB crm-relationship",
        JSON.stringify({ receipts: 2, contacts: 1, companies: 1, links: 1, enrolled: 0 }),
      );
    } finally {
      await verify.end();
    }
  }
} finally {
  if (started) ctl("-m", "fast", "-w", "stop");
  rmSync(fixture, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
}
