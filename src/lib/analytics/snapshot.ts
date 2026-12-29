import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "../op-error";
import { workAccess } from "../sales/authority";
import { readSnapshot } from "../sales/snapshot";
import { issuer } from "../sales/plans/context";
import type { Caller } from "../sales/work";

type ReportTool = "sales_analytics" | "numbers_summary";
export type Snapshot = {
  userId: string;
  orgId: string;
  now: Date;
  query: <T>(statement: Prisma.Sql) => Promise<T[]>;
};
function overBudget() {
  return new OpError("The report took too long. Choose a shorter range and try again.", 422);
}
function cancelled(e: unknown) {
  const error = e as {
    code?: string;
    meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } };
  } | null;
  return error?.meta?.code === "57014" || error?.meta?.driverAdapterError?.cause?.originalCode === "57014";
}

// Give every aggregate the same workspace, time and PostgreSQL snapshot.
// Budget includes connection wait, authorization, retries and elapsed SQL.
// Transaction-local settings disappear before a pool connection is reused.
export async function reportSnapshot<T>(c: Caller, tool: ReportTool, read: (s: Snapshot) => Promise<T>) {
  const deadline = performance.now() + 5000;
  function remaining() {
    const ms = Math.floor(deadline - performance.now());
    if (ms < 1) throw overBudget();
    return String(ms);
  }
  try {
    return await readSnapshot(async (tx) => {
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT
        set_config('statement_timeout', ${remaining()},true),
        set_config('jit','off',true) AS jit,
        date_trunc('milliseconds',transaction_timestamp()) AT TIME ZONE 'UTC' AS now`;
      const { binding } = await workAccess(tx, c, { tool });
      if (!binding || !issuer() || binding.issuer !== issuer())
        throw new OpError("Connect the original Admetos workspace to read reports.", 403);
      async function query<Row>(statement: Prisma.Sql) {
        await tx.$executeRaw`SELECT set_config('statement_timeout', ${remaining()},true)`;
        const result = await tx.$queryRaw<Row[]>(statement);
        remaining();
        return result;
      }
      const report = await read({ userId: c.userId, orgId: binding.orgId, now, query });
      remaining();
      return report;
    });
  } catch (e) {
    if (cancelled(e)) throw overBudget();
    throw e;
  }
}
