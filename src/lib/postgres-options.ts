import type { PoolConfig } from "pg";

// Query parameters that only Prisma's old Rust engine understood. node-postgres
// would ignore some and forward others to Postgres as unknown settings.
const PRISMA_ONLY_PARAMS = ["pgbouncer", "connection_limit", "pool_timeout", "schema", "statement_cache_size"];

/**
 * Turns the Supabase pooled URL into a node-postgres pool config that behaves
 * the way Prisma's engine did with the same URL:
 *
 * - `sslmode=require` / `prefer` mean "encrypt, do not verify" (libpq). Plain
 *   node-postgres treats them as verify-full, which rejects Supabase's
 *   certificate chain, so libpq semantics are switched on explicitly.
 * - `connect_timeout` (seconds) and `connection_limit` map to the pool options
 *   node-postgres reads; `schema` becomes the adapter's schema.
 */
export function pgConnection(url: string | undefined): { pool: PoolConfig; schema?: string } {
  if (!url) return { pool: {} };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { pool: { connectionString: url } };
  }
  const q = parsed.searchParams;
  const pool: PoolConfig = {};

  const timeout = Number(q.get("connect_timeout"));
  if (Number.isFinite(timeout) && timeout > 0) pool.connectionTimeoutMillis = timeout * 1000;
  const limit = Number(q.get("connection_limit"));
  if (Number.isInteger(limit) && limit > 0) pool.max = limit;
  const schema = q.get("schema") || undefined;

  for (const p of PRISMA_ONLY_PARAMS) q.delete(p);
  q.delete("connect_timeout");

  const sslmode = q.get("sslmode");
  if (sslmode && !sslmode.startsWith("verify-") && !q.has("uselibpqcompat")) q.set("uselibpqcompat", "true");

  pool.connectionString = parsed.toString();
  return { pool, schema };
}

// Prisma can submit sibling relation reads at once on one transaction.
// pg 8.23 supports ordered pipelining for these complete statements.
// Cursor-based exports, migrations and LISTEN keep their own clients.
export function runtimeConnection(url: string | undefined, pipeline: string | undefined) {
  const { pool, schema } = pgConnection(url);
  return { pool: { ...pool, pipeline: pipeline !== "0" }, schema };
}
