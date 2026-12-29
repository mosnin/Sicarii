import { describe, expect, it } from "vitest";
import { mailIndexes, queueIndexes } from "../scripts/mail-indexes.mjs";
import { hasStatements, isDestructive, withoutIndexDrop } from "../scripts/db-deploy.mjs";

// What `prisma migrate diff` prints against a database that holds the HNSW
// index: Prisma cannot describe it, so it always proposes dropping it.
const DIFF = `-- DropIndex
DROP INDEX "memory_chunks_embedding_hnsw_idx";

-- AlterTable
ALTER TABLE "contacts" ADD COLUMN     "enrichmentCorrectedAt" TIMESTAMP(3);
`;

describe("pnpm db:deploy", () => {
  it("never drops the vector index Prisma cannot see", () => {
    const sql = withoutIndexDrop(DIFF);
    expect(sql).not.toContain("memory_chunks_embedding_hnsw_idx");
    expect(sql).toContain('ALTER TABLE "contacts" ADD COLUMN');
  });

  it("finds nothing to apply when the index drop was the whole diff", () => {
    const sql = withoutIndexDrop('-- DropIndex\nDROP INDEX "memory_chunks_embedding_hnsw_idx";\n');
    expect(hasStatements(sql)).toBe(false);
  });

  it("keeps the queue indexes across schema upgrades and builds each independently", () => {
    for (const name of Object.keys(mailIndexes)) {
      expect(hasStatements(withoutIndexDrop(`DROP INDEX "${name}";`))).toBe(false);
      expect(hasStatements(withoutIndexDrop(`DROP INDEX "public"."${name}";`))).toBe(false);
      expect(hasStatements(withoutIndexDrop(`DROP INDEX "${name}_old";`))).toBe(true);
    }
    expect(queueIndexes(true).map((s) => s.replace("CONCURRENTLY ", ""))).toEqual(queueIndexes());
    expect(queueIndexes(true).every((s) => s.split(";").length === 2)).toBe(true);
  });

  it("keeps any other index drop", () => {
    expect(withoutIndexDrop('-- DropIndex\nDROP INDEX "contacts_userId_idx";\n')).toContain(
      'DROP INDEX "contacts_userId_idx"',
    );
  });

  it("applies additive changes and refuses ones that can lose data", () => {
    expect(isDestructive(withoutIndexDrop(DIFF))).toBe(false);
    expect(isDestructive('CREATE TABLE "admetos_links" ("id" TEXT NOT NULL);')).toBe(false);
    expect(isDestructive('ALTER TABLE "contacts" DROP COLUMN "notes";')).toBe(true);
    expect(isDestructive('DROP TABLE "swarm_runs";')).toBe(true);
    expect(isDestructive('ALTER TABLE "contacts" ALTER COLUMN "email" SET NOT NULL;')).toBe(true);
    expect(isDestructive('ALTER TABLE "pipeline_entries" ALTER COLUMN "amount" TYPE BIGINT;')).toBe(true);
    expect(isDestructive('DROP TYPE "EntityStatus";')).toBe(true);
  });
});
