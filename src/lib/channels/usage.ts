import { Prisma } from "@/generated/prisma/client";
import { CREDIT_COSTS } from "@/lib/credits";
import { OpError } from "@/lib/op-error";

export type PaidUsage = { day: string; action: string; wallet: "local" | "admetos"; credits: bigint };

// A local meter settles into exactly one CreditLedger row. A shared meter
// gets a Billing receipt instead. Never combine local meters with their
// own ledger entries or treat a plan change as a product action.
export function paidActions(userId: string, from: Date, to: Date) {
  const actions = Prisma.join(Object.keys(CREDIT_COSTS));
  return Prisma.sql`
      SELECT "createdAt" AS at, action, ref, 'local' AS wallet, -delta::bigint AS credits
      FROM credit_ledger WHERE "userId"=${userId}
        AND "createdAt" >= ${from} AND "createdAt" < ${to} AND delta < 0
        AND action IN (${actions})
      UNION ALL
      SELECT "updatedAt" AS at, action, ref, 'admetos' AS wallet, units::bigint * price AS credits
      FROM scalar_sales_meters m
      WHERE "userId"=${userId} AND "orgId" IS NOT NULL AND state='paid'
        AND "updatedAt" >= ${from} AND "updatedAt" < ${to}
        AND "holdId" ~ '^hld_[A-Za-z0-9]{24}$' AND "ledgerId" ~ '^led_[A-Za-z0-9]{24}$'
        AND EXISTS (SELECT 1 FROM admetos_workspaces w WHERE w."workspaceId"=m."userId"
                    AND w."orgId"=m."orgId" AND w.issuer=m.issuer)
        AND units > 0 AND price > 0 AND units::bigint * price <= ceiling
        AND action IN (${actions})
  `;
}

export function usageQuery(userId: string, from: Date, to: Date, timeZone: string) {
  return Prisma.sql`
    WITH charged AS (${paidActions(userId, from, to)})
    SELECT to_char((at AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone},'YYYY-MM-DD') AS day,
           action, wallet, sum(credits)::bigint AS credits
    FROM charged GROUP BY 1,2,3 ORDER BY 1,2,3`;
}
export function assembleUsage(rows: PaidUsage[]) {
  const byDay = new Map<string, { day: string; credits: number; byAction: Record<string, number> }>();
  const byWallet = { local: 0, admetos: 0 };
  let totalCredits = 0;
  for (const r of rows) {
    const credits = Number(r.credits);
    totalCredits += credits;
    if (
      !Number.isSafeInteger(credits) ||
      credits <= 0 ||
      !Number.isSafeInteger(totalCredits) ||
      !Object.hasOwn(CREDIT_COSTS, r.action) ||
      !Object.hasOwn(byWallet, r.wallet)
    )
      throw new OpError("Review usage receipts for a shorter period.", 422);
    const entry = byDay.get(r.day) ?? { day: r.day, credits: 0, byAction: {} };
    entry.credits += credits;
    entry.byAction[r.action] = (entry.byAction[r.action] ?? 0) + credits;
    byDay.set(r.day, entry);
    byWallet[r.wallet] += credits;
  }
  return { totalCredits, byDay: [...byDay.values()], byWallet, scope: "workspace" as const };
}
