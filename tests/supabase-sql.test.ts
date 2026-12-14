import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "..");

// prisma/supabase-setup.sql is generated from the schema; this is what keeps
// it from drifting the way it once did (26 tables behind).
describe("prisma/supabase-setup.sql", () => {
  it("is exactly what scripts/supabase-sql.mjs generates from the schema", () => {
    const out = execFileSync("node", ["scripts/supabase-sql.mjs", "--check"], { cwd: root, encoding: "utf8" });
    expect(out).toContain("matches the schema");
  }, 60_000);

  it("creates every table the schema maps", () => {
    const schema = readFileSync(path.join(root, "prisma/schema.prisma"), "utf8");
    const sql = readFileSync(path.join(root, "prisma/supabase-setup.sql"), "utf8");
    const tables = [...schema.matchAll(/@@map\("([^"]+)"\)/g)].map((m) => m[1]);
    expect(tables.length).toBeGreaterThan(40);
    for (const t of tables) expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${t}"`);
    expect(sql).toContain('ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "amount" INTEGER;');
    expect(sql).toContain('ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "currency" TEXT;');
  });
});
