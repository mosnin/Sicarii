import { createHash } from "node:crypto";
import type { z } from "zod";
import { OpError } from "@/lib/op-error";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import type { Caller } from "../work";
import { workAccess } from "../authority";
import { audience } from "../live";
import { readSnapshot, readConflict } from "../snapshot";

export type Tx = Prisma.TransactionClient;
export type { Caller };
type Read =
  | "sales_outbox"
    | "sales_campaign_outcomes"
  | "sales_workbook_plan"
  | "sales_workbooks"
  | "sales_workbook_runs"
  | "sales_evaluate_workbook"
  | "sales_fields"
  | "sales_records"
  | "sales_views"
  | "sales_field_history";
type Write =
  | "sales_queue_workbook"
  | "sales_save_workbook"
  | "sales_capture_workbook"
  | "workbook_archive"
  | "workbook_apply"
  | "sales_set_fields"
  | "sales_save_view"
  | "field_admin"
  | "import"
  | "sales_remove_view";
export function parse<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
  const p = schema.safeParse(raw);
  if (!p.success) {
    const path = p.error.issues[0]?.path.slice(0, 5).join(".");
    throw new OpError(path ? "Check " + path + " in the CRM request." : "Check the CRM request.");
  }
  return p.data;
}
export function digest(value: unknown) {
  const encoded = JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
  return createHash("sha256").update(encoded).digest("hex");
}
export const owner = (c: Caller) => digest(["crm", c.userId, c.actor]);
export function by(c: Caller, id: string) {
  const [kind, ref] = id.split("/");
  return owner(c) === ref ? "You" : (kind === "human" ? "Member " : "Agent ") + ref.slice(0, 8);
}
export const author = (c: Caller) => (c.actor.startsWith("human:") ? "human" : "agent") + "/" + owner(c);

async function access(tx: Tx, c: Caller, action: Read | Write, admin = false) {
  const tool =
    action === "field_admin" ||
    action === "import" ||
    action === "workbook_archive" ||
    action === "workbook_apply"
      ? undefined
      : action;
  const a = await workAccess(tx, c, { tool, admin });
  if (!a.binding) throw new OpError("An active Admetos workspace is required.", 403);
}
export function read<T>(c: Caller, action: Read, fn: (tx: Tx) => Promise<T>, admin = false) {
  return readSnapshot(async (tx) => {
    await access(tx, c, action, admin);
    return fn(tx);
  });
}
export async function lock(tx: Tx, key: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 424636))`;
}
export type Receipt = {
  id?: string;
  revision?: number;
  updated?: number;
  skipped?: number;
  unchanged?: number;
  archived?: boolean;
  removed?: boolean;
  queued?: number;
  reviews?: number;
  maximumMicros?: number;
};
export async function write(
  c: Caller,
  action: Write,
  q: { requestKey: string },
  admin: boolean,
  fn: (tx: Tx, batch: string) => Promise<Receipt>,
  beforeAccess?: (tx: Tx) => Promise<void>,
) {
  const { userId } = c;
  const batch = digest([owner(c), q.requestKey]);
  const fingerprint = digest([action, q]);
  try {
    return await prisma.$transaction(
      async (tx) => {
        // Every identical request, including the first attempt, competes for one
        // short-lived lock. Never return a replay to a withdrawn principal.
        await lock(tx, batch);
        await beforeAccess?.(tx);
        await access(tx, c, action, admin);
        const seen = await tx.salesCrmRequest.findUnique({ where: { userId_batch: { userId, batch } } });
        if (seen) {
          if (seen.digest !== fingerprint)
            throw new OpError("Use a new request key for a different change.", 409);
          return { ...(seen.receipt as Receipt), batch, replay: true };
        }
        const receipt = await fn(tx, batch);
        // Record locks can outlast a key's expiry. Check again before commit.
        await access(tx, c, action, admin);
        await tx.salesCrmRequest.create({ data: { userId, batch, digest: fingerprint, action, receipt } });
        if (process.env.SCALAR_LIVE_POSTGRES_URL)
          await tx.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(userId)})`;
        return { ...receipt, batch, replay: false };
      },
      { timeout: 10000, maxWait: 3000 },
    );
  } catch (e) {
    if (readConflict(e))
      throw new OpError(
        "A concurrent change interrupted this request. Refresh and retry with the same key.",
        409,
      );
    throw e;
  }
}
