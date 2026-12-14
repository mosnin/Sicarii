import type { User } from "@/generated/prisma/client";
import { getAuthContextOrNull } from "@/lib/auth-utils";

/**
 * Resolve the Prisma account for the current session in a server component:
 * the personal row, or the workspace row when a team is the active context (so
 * dashboard pages transparently show the shared team CRM). Same resolver as
 * the API routes (getAuthContext), so Clerk and Sign in with Admetos share one
 * answer. Returns null only when signed out.
 */
export async function getDbUser(): Promise<User | null> {
  const ctx = await getAuthContextOrNull();
  return ctx?.account ?? null;
}
