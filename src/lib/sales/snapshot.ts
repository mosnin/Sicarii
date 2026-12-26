import type { Prisma } from "@/generated/prisma/client";
import { setTimeout as pause } from "node:timers/promises";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";

// Prisma's PostgreSQL adapter reports the same database serialization
// conflict differently on generated reads and raw SELECT ... FOR SHARE.
export function readConflict(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const { code, meta } = error as {
    code?: string;
    meta?: {
      code?: string;
      driverAdapterError?: { cause?: { kind?: string; originalCode?: string } };
    };
  };
  if (code === "P2034") return true;
  if (code !== "P2010") return false;
  const cause = meta?.driverAdapterError?.cause;
  return (
    meta?.code === "40001" ||
    meta?.code === "40P01" ||
    cause?.kind === "TransactionWriteConflict" ||
    cause?.originalCode === "40001" ||
    cause?.originalCode === "40P01"
  );
}

// Only repeat a database read. Reopen the entire snapshot and recheck
// access at the beginning of every attempt. Never wrap I/O, spending,
// claiming, logging or publishing. Keep a single deadline across attempts.
export async function readSnapshot<T>(read: (tx: Prisma.TransactionClient) => Promise<T>) {
  const deadline = performance.now() + 8000;
  const busy = () => new OpError("Workspace access changed during the read. Refresh to check again.", 409);
  for (let attempt = 0; attempt < 4; attempt++) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 25) throw busy();
    try {
      return await prisma.$transaction(read, {
        isolationLevel: "RepeatableRead",
        timeout: remaining,
        maxWait: Math.min(remaining, 2000),
      });
    } catch (error) {
      if (!readConflict(error)) throw error;
      if (attempt === 3) throw busy();
      await pause(Math.ceil((1 + Math.random()) * 3 * 2 ** attempt));
    }
  }
  throw busy();
}
