import { PrismaPg } from "@prisma/adapter-pg";
import { pgConnection, runtimeConnection } from "./postgres-options";
import { PrismaClient } from "@/generated/prisma/client";

export { pgConnection };

// Reuse a single PrismaClient across hot reloads in dev to avoid exhausting
// database connections.
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createClient() {
  const { pool, schema } = runtimeConnection(process.env.POSTGRES_PRISMA_URL, process.env.SCALAR_PG_PIPELINE);
  return new PrismaClient({
    adapter: new PrismaPg(pool, schema ? { schema } : undefined),
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });
}

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
