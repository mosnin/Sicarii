import type { Prisma } from "@/generated/prisma/client";
import { safeSourceURL } from "@/lib/knowledge";
import { OpError } from "@/lib/op-error";
import { assessCopy, prepareCopy, statements, type Assessment, type Copy, type Quote } from "./copy-evidence";

type Tx = Prisma.TransactionClient;
type Draft = Copy & { userId: string; status: string; sentAt: Date | null };
type Source = { statement: string; id: string; url: string; expiresAt: Date; active: boolean };
export type Checked = { evidence?: Assessment };
const pending = new Set(["PENDING_APPROVAL", "HELD", "APPROVED", "SENDING"]);

// Check complete statements in one workspace, including unavailable matches.
// Keep the newest live grant for a statement. A duplicate, later authorization
// cannot inherit a message's approval because both proofs bind the source ID.
export async function withEvidence<T extends Draft>(
  tx: Tx,
  userId: string,
  rows: T[],
): Promise<(T & Checked)[]> {
  if (rows.some((r) => r.userId !== userId)) throw new OpError("Check the draft workspace.", 404);
  const prepared = rows.map((row) => (!row.sentAt && pending.has(row.status) ? prepareCopy(row) : null));
  const phrases = [...new Set(prepared.flatMap((doc) => (doc ? statements(doc) : [])))];
  const sources = new Map<string, Quote | null>();
  if (phrases.length) {
    const found = await tx.$queryRaw<Source[]>`
      SELECT DISTINCT ON (statement) statement, id, url, "expiresAt",
        ("approvedBy" LIKE 'human:_%' AND "revokedAt" IS NULL
        AND "createdAt" <= (statement_timestamp() AT TIME ZONE 'UTC')
        AND "expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')) AS active
      FROM scalar_sales_sources
      WHERE "userId"=${userId} AND statement=ANY(${phrases}::text[])
      ORDER BY statement,active DESC,"createdAt" DESC,id DESC`;
    for (const row of found) {
      const { statement, id, url, expiresAt } = row;
      sources.set(
        statement,
        row.active && safeSourceURL(url) ? { id, url, expiresAt: expiresAt.toISOString() } : null,
      );
    }
  }
  return rows.map((row, i) => {
    const doc = prepared[i];
    return { ...row, evidence: doc ? assessCopy(doc, sources) : undefined };
  });
}

// The lock is shared by dispatchers. A publication or withdrawal uses the
// matching exclusive lock. Check after acquiring it inside the reservation.
export async function dispatchEvidence<T extends Draft>(tx: Tx, userId: string, row: T) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${"scalar:knowledge:" + userId},0))`;
  const [checked] = await withEvidence(tx, userId, [row]);
  return checked;
}
