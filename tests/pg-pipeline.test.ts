import { Pool } from "pg";
import { it, expect } from "vitest";
import { runtimeConnection, pgConnection } from "@/lib/postgres-options";

const url = "postgresql://scalar@127.0.0.1:55488/scalar_test";
const local = process.env.SCALAR_LOCAL_FIXTURE === "1" && process.env.POSTGRES_PRISMA_URL === url;
it("keeps the runtime setting out of listener, export and schema clients", () => {
  const pooled = url + "?schema=crm&connection_limit=1&connect_timeout=2";
  expect(runtimeConnection(pooled, undefined)).toEqual({
    pool: { connectionString: url, connectionTimeoutMillis: 2000, max: 1, pipeline: true },
    schema: "crm",
  });
  expect(runtimeConnection(pooled, "0").pool.pipeline).toBe(false);
  expect(pgConnection(pooled).pool).not.toHaveProperty("pipeline");
});

it.skipIf(!local)("keeps results ordered, handles a failed statement and reuses one session", async () => {
  const { pool } = runtimeConnection(url + "?connection_limit=1", "1");
  const db = new Pool(pool);
  try {
    const client = await db.connect();
    let backend: number;
    try {
      expect(client.pipeline).toBe(true);
      backend = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await client.query("CREATE TEMPORARY TABLE turns(id int primary key)");
      await client.query("BEGIN");
      const rows = await Promise.all(
        Array.from({ length: 64 }, (_, i) =>
          client.query("INSERT INTO turns VALUES($1::int) RETURNING id", [i]),
        ),
      );
      expect(rows.map((r) => r.rows[0].id)).toEqual(Array.from({ length: 64 }, (_, i) => i));
      await client.query("COMMIT");
      await client.query("BEGIN");
      const result = await Promise.allSettled(
        [100, 1, 101].map((i) => client.query("INSERT INTO turns VALUES($1::int) RETURNING id", [i])),
      );
      expect(result).toMatchObject([
        { status: "fulfilled", value: { rows: [{ id: 100 }] } },
        { status: "rejected", reason: { code: "23505" } },
        { status: "rejected", reason: { code: "25P02" } },
      ]);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    expect(
      (await db.query("SELECT pg_backend_pid() AS pid,count(*)::int AS n,max(id) AS last FROM turns")).rows,
    ).toEqual([{ pid: backend, n: 64, last: 63 }]);
  } finally {
    await db.end();
  }
});
