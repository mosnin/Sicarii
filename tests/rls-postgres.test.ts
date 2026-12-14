import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import type { PrismaClient } from "@/generated/prisma/client";
import { lockdown } from "../scripts/db-deploy.mjs";

// prisma/supabase-setup.sql and `pnpm db:deploy` lock every table away from
// Supabase's Data API roles. This runs them against a real, throwaway Postgres
// laid out the way Supabase lays it out: the tables' owner is a role that is
// NOT a superuser (superusers skip row level security, so a test as one would
// prove nothing), and anon and authenticated hold Supabase's default grants on
// everything that owner creates. Then it checks both halves: the API roles
// reach nothing, and Prisma, connecting as the owner, still does everything.
//
// Needs a local Postgres with pgvector (the schema has a vector column).
// Skipped, with the reason, where there is none; SCALAR_PG_BIN points it at a
// specific bin directory.

const root = path.resolve(__dirname, "..");
const setup = readFileSync(path.join(root, "prisma/supabase-setup.sql"), "utf8");

function findPostgres(): { bin: string; why?: undefined } | { bin?: undefined; why: string } {
  const candidates: string[] = [];
  if (process.env.SCALAR_PG_BIN) candidates.push(process.env.SCALAR_PG_BIN);
  try {
    candidates.push(execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim());
  } catch {}
  for (const v of ["18", "17", "16", "15"]) candidates.push(`/usr/lib/postgresql/${v}/bin`);
  const bin = candidates.find((d) => existsSync(path.join(d, "postgres")) && existsSync(path.join(d, "initdb")));
  if (!bin) return { why: "no local Postgres" };
  try {
    const share = execFileSync(path.join(bin, "pg_config"), ["--sharedir"], { encoding: "utf8" }).trim();
    if (!existsSync(path.join(share, "extension/vector.control"))) return { why: "Postgres has no pgvector" };
  } catch {
    return { why: "pg_config unreadable" };
  }
  // Postgres refuses to run as root; as root, run it as the postgres user.
  if (process.getuid?.() === 0) {
    try {
      execFileSync("id", ["postgres"], { stdio: "ignore" });
    } catch {
      return { why: "running as root with no postgres user" };
    }
  }
  return { bin };
}

const pg = findPostgres();
if (pg.why) console.warn(`tests/rls-postgres.test.ts skipped: ${pg.why}`);

const asRoot = process.getuid?.() === 0;
const run = (bin: string, args: string[]) =>
  asRoot ? (["runuser", ["-u", "postgres", "--", bin, ...args]] as const) : ([bin, args] as const);

const PORT = 54000 + (process.pid % 1000);
const SUPER = "supa";
const OWNER = "scalar_owner";
const API = ["anon", "authenticated"];

describe.skipIf(!pg.bin)("row level security on a real Postgres", () => {
  let dir = "";
  let data = "";
  let server: ChildProcess | undefined;
  const connect = async (user: string) => {
    const c = new Client({ host: dir, port: PORT, user, database: "postgres" });
    await c.connect();
    return c;
  };
  let admin: Client;
  let owner: Client;
  let prisma: PrismaClient;

  const tables = async () =>
    (
      await admin.query<{ t: string; rls: boolean; force: boolean }>(
        `SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS force FROM pg_class c
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') ORDER BY 1`,
      )
    ).rows;

  /** Runs `sql` as one of the API roles, the way PostgREST does (SET ROLE). */
  const asApi = async (role: string, sql: string) => {
    await admin.query("BEGIN");
    try {
      await admin.query(`SET LOCAL ROLE ${role}`);
      return await admin.query(sql);
    } finally {
      await admin.query("ROLLBACK");
    }
  };

  beforeAll(async () => {
    const bin = pg.bin!;
    dir = mkdtempSync(path.join(os.tmpdir(), "scalar-rls-"));
    chmodSync(dir, 0o777);
    data = path.join(dir, "data");
    const [initCmd, initArgs] = run(path.join(bin, "initdb"), ["-D", data, "-U", SUPER, "-A", "trust", "--no-sync", "-E", "UTF8"]);
    execFileSync(initCmd, [...initArgs], { stdio: "ignore" });
    const [cmd, args] = run(path.join(bin, "postgres"), ["-D", data, "-k", dir, "-p", String(PORT), "-c", "listen_addresses=", "-c", "fsync=off"]);
    server = spawn(cmd, [...args], { stdio: "ignore" });
    for (let i = 0; ; i++) {
      try {
        admin = await connect(SUPER);
        break;
      } catch (e) {
        if (i > 100) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    // Supabase's shape: a non-superuser owner that owns public, extensions
    // installed by the platform, and the API roles granted everything the
    // owner creates (supabase/postgres's default privileges).
    await admin.query(`
      CREATE ROLE ${OWNER} LOGIN;
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      ALTER SCHEMA public OWNER TO ${OWNER};
      GRANT CREATE ON DATABASE postgres TO ${OWNER};
      CREATE EXTENSION vector;
      CREATE EXTENSION pgcrypto;
      GRANT USAGE ON SCHEMA public TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated;
    `);
    owner = await connect(OWNER);
    // A function the owner made before the lockdown, with Supabase's grants on it.
    await owner.query(`CREATE FUNCTION public.scalar_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
    await owner.query(setup);
    // Re-running it is part of the contract: the SQL Editor and db:deploy both may.
    await owner.query(setup);
    await owner.query(lockdown());
    // The app's own client (src/lib/prisma.ts), pointed at this database the
    // way production points it at Supabase: one URL, as the owner.
    process.env.POSTGRES_PRISMA_URL = `postgresql://${OWNER}@localhost:${PORT}/postgres?host=${encodeURIComponent(dir)}`;
    prisma = (await import("@/lib/prisma")).prisma;
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await owner?.end();
    await admin?.end();
    if (server && server.exitCode === null) {
      const [cmd, args] = run(path.join(pg.bin!, "pg_ctl"), ["-D", data, "-m", "immediate", "-w", "stop"]);
      try {
        execFileSync(cmd, [...args], { stdio: "ignore" });
      } catch {
        server.kill("SIGKILL");
      }
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it("turns row level security on for every table, and never forces it", async () => {
    const rows = await tables();
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.filter((r) => !r.rls).map((r) => r.t)).toEqual([]);
    expect(rows.filter((r) => r.force).map((r) => r.t)).toEqual([]);
    expect((await admin.query("SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public'")).rows[0].n).toBe(0);
  });

  it("leaves the API roles no privilege on any table, sequence or own function", async () => {
    for (const role of API) {
      const open = await admin.query(
        `SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
           AND (has_table_privilege($1, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             OR (c.relkind = 'S' AND has_sequence_privilege($1, c.oid, 'USAGE,SELECT,UPDATE')))`,
        [role],
      );
      expect(open.rows.map((r) => r.relname)).toEqual([]);
      expect((await admin.query("SELECT has_function_privilege($1, 'public.scalar_probe()', 'EXECUTE') AS x", [role])).rows[0].x).toBe(false);
      await expect(asApi(role, `SELECT * FROM "users"`)).rejects.toThrow(/permission denied/);
      await expect(asApi(role, `INSERT INTO "users" ("id", "clerkId", "email", "updatedAt") VALUES ('x', 'x', 'x', now())`)).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  it("lets Prisma, as the owner, still create, read, update and delete", async () => {
    const user = await prisma.user.create({ data: { clerkId: "user_rls", email: "a@example.com" } });
    const contact = await prisma.contact.create({ data: { userId: user.id, name: "Ada", tags: ["x"] } });
    const found = await prisma.user.findUnique({ where: { id: user.id }, include: { contacts: true } });
    expect(found?.contacts.map((c) => c.id)).toEqual([contact.id]);
    await prisma.contact.update({ where: { id: contact.id }, data: { name: "Ada L." } });
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })).name).toBe("Ada L.");
    await prisma.$transaction([prisma.contact.deleteMany({ where: { userId: user.id } }), prisma.user.delete({ where: { id: user.id } })]);
    expect(await prisma.user.count({ where: { clerkId: "user_rls" } })).toBe(0);
    // Raw SQL the app runs (memory recall orders by the pgvector cosine operator).
    const rows = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "memory_chunks" ORDER BY 1`);
    expect(rows[0].n).toBe(0);
  });

  it("still hides every row if a grant comes back, because RLS has no policy", async () => {
    await owner.query(`INSERT INTO "users" ("id", "clerkId", "email", "updatedAt") VALUES ('u1', 'c1', 'b@example.com', now())`);
    await owner.query(`GRANT SELECT ON "users" TO anon`);
    try {
      expect((await asApi("anon", `SELECT * FROM "users"`)).rows).toEqual([]);
      expect((await owner.query(`SELECT "id" FROM "users"`)).rows.map((r) => r.id)).toEqual(["u1"]);
    } finally {
      await owner.query(`REVOKE SELECT ON "users" FROM anon`);
      await owner.query(`DELETE FROM "users" WHERE "id" = 'u1'`);
    }
  });

  it("covers a table added later: no grant at once, and RLS on the next deploy", async () => {
    await owner.query(`CREATE TABLE "later_table" ("id" text PRIMARY KEY)`);
    for (const role of API) {
      expect((await admin.query(`SELECT has_table_privilege($1, 'public.later_table', 'SELECT') AS x`, [role])).rows[0].x).toBe(false);
    }
    await owner.query(lockdown());
    expect((await tables()).find((r) => r.t === "later_table")?.rls).toBe(true);
    await owner.query(`DROP TABLE "later_table"`);
  });
});
