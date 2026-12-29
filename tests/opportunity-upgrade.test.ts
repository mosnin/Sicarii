import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { describe, it, expect } from "vitest";
import { planUpgrade } from "../scripts/db-deploy.mjs";
import {
  buildDealIndex,
  previousDealIndex,
  dealIndex,
  finishDealIndex,
  inspectDealIndex,
} from "../scripts/opportunity-index.mjs";

const oldDrop = `DROP INDEX "${previousDealIndex}";`;
const proposed = `CREATE UNIQUE INDEX "${dealIndex}" ON "pipeline_entries"("pipelineId", "contactId", "opportunityKey");`;
const simple = `ALTER TABLE "pipeline_entries" ADD COLUMN "opportunityKey" TEXT NOT NULL DEFAULT 'primary';`;

describe("opportunity release plan", () => {
  it("commits the policy with the schema and verifies the new index before retiring its predecessor", () => {
    for (const stage of [true, false]) {
      const steps = planUpgrade([oldDrop, simple, proposed].join("\n"), stage);
      const schema = steps[0][1];
      expect(schema.startsWith("BEGIN;")).toBe(true);
      expect(schema).toContain(simple);
      expect(schema).toContain('ALTER TABLE "pipeline_entries" ENABLE ROW LEVEL SECURITY;');
      expect(schema.endsWith("COMMIT;")).toBe(true);
      expect(schema).not.toContain("DROP INDEX");
      expect(schema).not.toContain(dealIndex);
      expect(steps.at(-2)?.[1]).toBe(buildDealIndex);
      expect(steps.at(-1)?.[1].includes("DROP INDEX")).toBe(!stage);
      expect(steps.at(-1)?.[1]).toContain("checked.valid");
    }
  });

  it("refuses unrecognized removals and transaction-incompatible changes even in staging", () => {
    for (const sql of [
      'DROP INDEX "other";',
      'DROP INDEX "other"."' + previousDealIndex + '";',
      oldDrop.replace(";", " CASCADE;"),
      'ALTER TABLE "contacts" DROP CONSTRAINT "key";',
      'ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;',
      'ALTER TABLE "deals" RENAME TO old;',
      'DELETE FROM "pipeline_entries";',
      'UPDATE "users" SET "email" = NULL;',
    ])
      expect(() => planUpgrade(sql, true), sql).toThrow(/review/i);
  });
});

const url = "postgresql://scalar@127.0.0.1:55488/scalar_test";
const fixture = process.env.SCALAR_LOCAL_FIXTURE === "1" && process.env.POSTGRES_PRISMA_URL === url;

describe.skipIf(!fixture)("opportunity upgrade on PostgreSQL", () => {
  it("leaves protected purchases untouched through drift, staging and repeated cutovers", async () => {
    const db = new Client({ connectionString: url });
    const scope = "case_" + randomUUID().replaceAll("-", "");
    await db.connect();
    try {
      await db.query(`BEGIN;
        CREATE SCHEMA "${scope}";
        SET LOCAL search_path TO "${scope}";
        CREATE TABLE pipeline_entries(id TEXT PRIMARY KEY, "pipelineId" TEXT NOT NULL, "contactId" TEXT NOT NULL);
        CREATE UNIQUE INDEX "${previousDealIndex}" ON pipeline_entries("pipelineId","contactId");
        INSERT INTO pipeline_entries VALUES ('original','p','c');
        ${simple}`);
      const read = async () => (await db.query(inspectDealIndex, [scope])).rows[0];
      const reject = async (setup: string) => {
        await db.query("SAVEPOINT broken");
        if (setup) await db.query(setup);
        await expect(db.query(finishDealIndex())).rejects.toThrow(/opportunity/i);
        await db.query("ROLLBACK TO broken");
        expect(await read()).toMatchObject({ legacy: true, original: true, valid: false });
      };
      for (const setup of [
        "",
        proposed.replace("UNIQUE ", ""),
        proposed.replace('"contactId", "opportunityKey"', '"opportunityKey", "contactId"'),
        proposed.replace('"opportunityKey"', '"opportunityKey" DESC'),
        proposed.replace('"opportunityKey"', '"opportunityKey" text_pattern_ops'),
        proposed.replace(";", " WHERE id <> 'test';"),
        proposed.replace(', "opportunityKey")', ') INCLUDE ("opportunityKey")'),
        proposed + ' ALTER TABLE pipeline_entries ALTER COLUMN "opportunityKey" DROP NOT NULL;',
        proposed + ' ALTER TABLE pipeline_entries ALTER COLUMN "opportunityKey" DROP DEFAULT;',
        proposed + ` ALTER TABLE pipeline_entries ALTER COLUMN "opportunityKey" SET DEFAULT 'other';`,
        proposed +
          ` DROP INDEX "${previousDealIndex}"; CREATE INDEX "${previousDealIndex}" ON pipeline_entries(id);`,
      ])
        await reject(setup);
      await db.query(proposed);
      await db.query(finishDealIndex(true));
      expect(await read()).toMatchObject({ valid: true, original: true, legacy: true, import_default: true });
      const rows = await db.query('SELECT id, "opportunityKey" AS key FROM pipeline_entries');
      expect(rows.rows).toEqual([{ id: "original", key: "primary" }]);
      await db.query(finishDealIndex());
      await db.query(finishDealIndex());
      expect(await read()).toMatchObject({ valid: true, legacy: false });
      const insert = async (key: string) =>
        db.query(`INSERT INTO pipeline_entries VALUES ($1,'p','c',$2) ON CONFLICT DO NOTHING`, [
          randomUUID(),
          key,
        ]);
      expect((await insert("primary")).rowCount).toBe(0);
      expect((await insert("renewal")).rowCount).toBe(1);
      expect((await insert("renewal")).rowCount).toBe(0);
    } finally {
      await db.query("ROLLBACK");
      await db.end();
    }
  });
});
