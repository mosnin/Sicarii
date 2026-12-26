import { Client } from "pg";
import { describe, it, expect } from "vitest";
import { expectedStorage, verifyStorage } from "../scripts/verify-storage.mjs";

describe("release layout", () => {
  it("checks generated tables, columns, primary keys, ordered prerequisites and typed links", () => {
    const contract = expectedStorage();
    expect(contract.indexes.filter((i) => i.primary).length).toBe(contract.tables.length);
    expect(contract.columns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "scalar_rate_windows.granted", required: true }),
        expect.objectContaining({ name: "scalar_sales_tasks.ordinal", required: true }),
        expect.objectContaining({ name: "scalar_rate_windows.untilMs", type: "bigint" }),
      ]),
    );
    expect(contract.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: "scalar_sales_dependencies",
          left: ["projectId", "requiredId"],
          right: ["projectId", "id"],
        }),
      ]),
    );
  });
  it.skipIf(
    process.env.SCALAR_LOCAL_FIXTURE !== "1" ||
      process.env.POSTGRES_PRISMA_URL !== "postgresql://scalar@127.0.0.1:55488/scalar_test",
  )("rejects a stale counter and accepts the full release under a read-only snapshot", async () => {
    const client = new Client({ connectionString: process.env.POSTGRES_PRISMA_URL });
    await client.connect();
    try {
      const ready = await verifyStorage(client);
      expect(ready.issues).toEqual([]);
      expect(ready.ok).toBe(true);
      // Give this connection a local overlay, independent of any parallel
      // test. Rollback and disconnection remove the temporary definition.
      await client.query("CREATE TEMP TABLE scalar_rate_windows (bucket text PRIMARY KEY, used integer)");
      const {
        rows: [temp],
      } = await client.query("SELECT nspname FROM pg_namespace WHERE oid=pg_my_temp_schema()");
      // The full overlay is incomplete. Bound the summary in a normal CLI
      // response. An absent schema must not be accepted as current.
      const incomplete = await verifyStorage(client, temp.nspname);
      expect(incomplete.ok).toBe(false);
      expect(incomplete.issueCount).toBeGreaterThan(80);
      expect(incomplete.issues.length).toBeLessThanOrEqual(40);
      expect(JSON.stringify(incomplete)).not.toContain(temp.nspname);
      expect((await client.query("SHOW transaction_read_only")).rows[0].transaction_read_only).toBe("off");
    } finally {
      await client.end();
    }
  });
});
