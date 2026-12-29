import type { Prisma } from "@/generated/prisma/client";
import { audience } from "../live";

export const issuer = () => process.env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "") ?? "";
export async function changed(tx: Prisma.TransactionClient, userId: string) {
  if (process.env.SCALAR_LIVE_POSTGRES_URL)
    await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(userId)})`;
}
