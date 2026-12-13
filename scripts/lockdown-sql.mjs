// Locks Scalar's tables away from Supabase's Data API roles.
//
// Scalar reads and writes Postgres only through Prisma, over a server-side
// connection string whose user is `postgres` (POSTGRES_PRISMA_URL and
// POSTGRES_URL_NON_POOLING in .env.local.example). That role creates and so
// owns every table, and Postgres does not apply row level security to a
// table's owner unless the table is FORCEd, so Prisma is unaffected.
//
// Supabase's Data API (PostgREST, pg_graphql) runs as `anon` or
// `authenticated`, and Supabase grants those roles everything in `public` by
// default. If the API exposes `public`, anyone holding the anon key could read
// every row. Two independent locks, so either one alone still holds:
//
// 1. Row level security on every table, with no policies: deny all for any
//    role that is not the owner and does not bypass RLS.
// 2. The grants themselves revoked, on what exists now and (default
//    privileges) on what `postgres` creates later.
//
// Every model's table is named, so a table the schema maps but the database
// lacks fails loudly. A last loop then covers any other table this role owns
// in `public` (one made by hand, or a model added after this file was
// generated), so nothing is left open between deploys.
//
// FORCE ROW LEVEL SECURITY is deliberately absent: it would subject the owner,
// and with it Prisma, to the deny-all. Everything here is idempotent, and is
// run by both prisma/supabase-setup.sql (scripts/supabase-sql.mjs) and
// `pnpm db:deploy` (scripts/db-deploy.mjs). tests/rls.test.ts checks every
// model's table is covered, and tests/rls-postgres.test.ts runs it against a
// real Postgres: the API roles reach nothing, the owner still reads and writes.

/** The Data API roles that must reach nothing. */
export const API_ROLES = ["anon", "authenticated"];

/** Every table prisma/schema.prisma maps: `@@map("name")`, else the model name. */
export function tablesFromSchema(schema) {
  const tables = [];
  for (const m of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const mapped = /@@map\("([^"]+)"\)/.exec(m[2]);
    tables.push(mapped ? mapped[1] : m[1]);
  }
  return tables;
}

/** The SQL that enables RLS on `tables` and revokes the API roles. */
export function lockdownSql(tables) {
  const roles = API_ROLES.join(", ");
  const rls = tables.map((t) => `ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`).join("\n");
  return `-- Row level security on every table, with no policies: the Data API roles
-- (${roles}) read and write nothing. Prisma connects as the tables' owner,
-- which RLS does not apply to (never FORCE it, or Prisma is locked out too).
${rls}

-- Any other table this role owns in public, so none is ever left open.
DO $$
DECLARE t regclass;
BEGIN
  FOR t IN SELECT c.oid::regclass FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- And no grants for those roles to fall back on, now or for new objects.
-- Skipped for a role this database does not have (plain Postgres, not Supabase).
-- Functions: only this role's own (Prisma creates none; an extension's
-- functions belong to the extension's owner, and revoking them only warns),
-- and from PUBLIC too, which every role holds EXECUTE through by default.
DO $$
DECLARE r text;
DECLARE f regprocedure;
BEGIN
  FOREACH r IN ARRAY ARRAY[${API_ROLES.map((r) => `'${r}'`).join(", ")}] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r);
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
    FOR f IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
  END LOOP;
  FOR f IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
END $$;
`;
}
