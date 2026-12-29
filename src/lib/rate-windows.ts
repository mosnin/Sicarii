// Time belongs to PostgreSQL. All replicas use the same fixed windows,
// even if their Node clocks differ. An old request cannot rewind a window.
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";

function bucketOf(key: string, windowMs: number) {
  return createHash("sha256")
    .update("scalar:limits:v1:" + windowMs + ":" + key)
    .digest("hex");
}
type Decision = { success: boolean; remaining: number; resetAt: number };
type Queue = { take: (value: Decision) => void; fail: (error: unknown) => void }[];
export function createWindowCounter(batchSize = 128, report?: (size: number) => void) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 128)
    throw new RangeError("Invalid counter batch size.");
  const pending = new Map<string, Queue>();

  // Group requests already waiting in the same event-loop turn. Never
  // preallocate units to a replica. A denied batch and a database timeout
  // cannot create a second allowance in this process.
  return function takeWindow(key: string, limit: number, windowMs: number): Promise<Decision> {
    const bucket = bucketOf(key, windowMs);
    const local = bucket + ":" + limit;
    return new Promise((take, fail) => {
      let requests = pending.get(local);
      if (!requests) {
        const group: Queue = [];
        requests = group;
        pending.set(local, group);
        setImmediate(() => {
          if (pending.get(local) === group) pending.delete(local);
          report?.(group.length);
          grant(bucket, limit, windowMs, group).catch((e) => {
            for (const r of group) r.fail(e);
          });
        });
      }
      requests.push({ take, fail });
      if (requests.length === batchSize) pending.delete(local);
    });
  };
}
export const takeWindow = createWindowCounter();

async function grant(bucket: string, limit: number, windowMs: number, requests: Queue) {
  const count = Math.min(requests.length, limit);
  // The conflict clause runs under the row lock. RETURNING must report
  // the exact delta for this batch, including a partially filled window.
  // Use bigint for intermediate addition to avoid overflow at INT_MAX.
  const [row] = await prisma.$queryRaw<{ window_end: bigint; used: number | null; granted: number | null }[]>`
    WITH frame AS (
      SELECT (floor(EXTRACT(epoch FROM statement_timestamp()) * 1000 / ${windowMs}::numeric)::bigint + 1)
        * ${windowMs}::bigint AS window_end
    ), hit AS (
      INSERT INTO scalar_rate_windows AS w (bucket, "untilMs", used, granted)
      SELECT ${bucket}, window_end, ${count}::int, ${count}::int FROM frame
      ON CONFLICT (bucket) DO UPDATE
        SET used=CASE WHEN w."untilMs"=EXCLUDED."untilMs"
                 THEN LEAST(w.used::bigint+EXCLUDED.used,${limit}::int)::int ELSE EXCLUDED.used END,
            granted=CASE WHEN w."untilMs"=EXCLUDED."untilMs"
                 THEN LEAST(EXCLUDED.used,${limit}::int-w.used) ELSE EXCLUDED.used END,
            "untilMs"=EXCLUDED."untilMs"
      WHERE w."untilMs"<EXCLUDED."untilMs" OR
         (w."untilMs"=EXCLUDED."untilMs" AND w.used < ${limit}::int)
      RETURNING used,granted
    )
    SELECT window_end,used,granted FROM frame LEFT JOIN hit ON true`;
  if (!row) throw new Error("Missing rate decision.");
  const granted = row.granted ?? 0;
  const used = row.used ?? limit;
  const resetAt = Number(row.window_end);
  if (granted < 0 || granted > count || used < granted || used > limit || !Number.isSafeInteger(resetAt))
    throw new Error("Invalid rate decision.");
  requests.forEach(({ take }, i) => {
    const success = i < granted;
    take({ success, remaining: success ? limit - used + granted - 1 - i : 0, resetAt });
  });
}

export async function readWindow(key: string, limit: number, windowMs: number) {
  const bucket = bucketOf(key, windowMs);
  const [row] = await prisma.$queryRaw<{ wait: number }[]>`
    SELECT ceil(("untilMs" - EXTRACT(epoch FROM statement_timestamp()) * 1000)/1000)::int AS wait
    FROM scalar_rate_windows
    WHERE bucket=${bucket} AND used>=${limit}::int
      AND "untilMs" > EXTRACT(epoch FROM statement_timestamp()) * 1000`;
  return row?.wait ?? null;
}

// Do this in the existing bounded maintenance pass, outside the request.
// A live window may replace the same row before a cleanup can lock it.
export async function pruneRateWindows() {
  return prisma.$executeRaw`
   WITH batch AS (
     SELECT bucket FROM scalar_rate_windows
     WHERE "untilMs" <= floor(EXTRACT(epoch FROM statement_timestamp()) * 1000)::bigint
     ORDER BY "untilMs" LIMIT 5000 FOR UPDATE SKIP LOCKED
   )
   DELETE FROM scalar_rate_windows AS w USING batch
   WHERE w.bucket=batch.bucket AND w."untilMs" <= floor(EXTRACT(epoch FROM statement_timestamp()) * 1000)::bigint`;
}
