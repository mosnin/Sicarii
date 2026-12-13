import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { lockdown } from "../scripts/db-deploy.mjs";
import { API_ROLES, lockdownSql, tablesFromSchema } from "../scripts/lockdown-sql.mjs";

const root = path.resolve(__dirname, "..");
const schema = readFileSync(path.join(root, "prisma/schema.prisma"), "utf8");
const setup = readFileSync(path.join(root, "prisma/supabase-setup.sql"), "utf8");

// Every model's table, read independently of tablesFromSchema so a parser bug
// there cannot hide a table from this test.
const models = [...schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)].map(
  ([, name, body]) => /@@map\("([^"]+)"\)/.exec(body)?.[1] ?? name,
);

const rlsOn = (sql: string, table: string) => sql.includes(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`);

// Scalar reaches Postgres only through Prisma as the tables' owner. Supabase's
// Data API roles must reach nothing, whichever way the database was built.
describe("row level security", () => {
  it("is on for every model's table in prisma/supabase-setup.sql", () => {
    expect(models.length).toBeGreaterThan(40);
    expect(models.filter((t) => !rlsOn(setup, t))).toEqual([]);
  });

  it("is on for every model's table in what pnpm db:deploy runs", () => {
    const sql = lockdown();
    expect(models.filter((t) => !rlsOn(sql, t))).toEqual([]);
  });

  it("reads every model's table from the schema", () => {
    expect(tablesFromSchema(schema)).toEqual(models);
  });

  it("revokes the Data API roles, now and for new objects", () => {
    const sql = lockdownSql(["t"]);
    expect(API_ROLES).toEqual(["anon", "authenticated"]);
    for (const kind of ["TABLES", "SEQUENCES"]) expect(sql).toContain(`REVOKE ALL ON ALL ${kind} IN SCHEMA public FROM %I`);
    expect(sql).toContain("REVOKE ALL ON FUNCTION %s FROM %I");
    expect(sql).toContain("REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC");
    expect(sql).toContain("ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;");
    for (const kind of ["TABLES", "SEQUENCES", "FUNCTIONS"]) {
      expect(sql).toContain(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ${kind} FROM %I`);
    }
    // The setup file ends with exactly this block.
    expect(setup.endsWith(sql.slice(sql.indexOf("-- And no grants")))).toBe(true);
  });

  it("also covers any other table the owner holds in public", () => {
    const sql = lockdownSql([]);
    expect(sql).toContain("c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')");
    expect(sql).toContain("EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);");
  });

  it("never forces RLS onto the owner, which would lock Prisma out", () => {
    expect(setup).not.toMatch(/FORCE ROW LEVEL SECURITY/i);
    expect(lockdown()).not.toMatch(/FORCE ROW LEVEL SECURITY/i);
  });

  it("never grants the Data API roles anything", () => {
    expect(setup).not.toMatch(/\bGRANT\b[^;]*\bTO\b[^;]*\b(anon|authenticated)\b/i);
    expect(setup).not.toMatch(/CREATE POLICY/i);
  });
});
