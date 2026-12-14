import { describe, expect, it } from "vitest";
import { pgConnection } from "@/lib/prisma";

describe("pgConnection", () => {
  it("drops Prisma-only params and maps the ones node-postgres reads", () => {
    const { pool, schema } = pgConnection(
      "postgresql://u:p@db.example.com:6543/postgres?pgbouncer=true&connection_limit=1&connect_timeout=15&schema=crm",
    );
    expect(pool.max).toBe(1);
    expect(pool.connectionTimeoutMillis).toBe(15000);
    expect(schema).toBe("crm");
    const url = new URL(pool.connectionString!);
    expect([...url.searchParams.keys()]).toEqual([]);
  });

  it("keeps sslmode=require meaning encrypt without verification, as libpq does", () => {
    const { pool } = pgConnection("postgresql://u:p@db.example.com:5432/postgres?sslmode=require");
    const url = new URL(pool.connectionString!);
    expect(url.searchParams.get("sslmode")).toBe("require");
    expect(url.searchParams.get("uselibpqcompat")).toBe("true");
  });

  it("leaves verify modes and missing URLs alone", () => {
    const { pool } = pgConnection("postgresql://u:p@db.example.com:5432/postgres?sslmode=verify-full");
    expect(new URL(pool.connectionString!).searchParams.has("uselibpqcompat")).toBe(false);
    expect(pgConnection(undefined)).toEqual({ pool: {} });
  });
});
