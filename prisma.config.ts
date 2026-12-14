// Prisma CLI configuration (generate, db push, migrate diff, studio).
//
// Prisma 7 no longer reads connection URLs from the schema or loads .env by
// itself. The CLI talks to Postgres over the direct connection
// (POSTGRES_URL_NON_POOLING, injected by the Supabase Vercel integration);
// the app connects through the pooled URL in src/lib/prisma.ts. Generating the
// client needs no database, so a missing URL only fails commands that connect.
import { config } from "dotenv";
import { defineConfig } from "prisma/config";

config({ path: [".env.local", ".env"], quiet: true });

const url = process.env.POSTGRES_URL_NON_POOLING ?? process.env.POSTGRES_PRISMA_URL;

export default defineConfig({
  schema: "prisma/schema.prisma",
  ...(url ? { datasource: { url } } : {}),
});
