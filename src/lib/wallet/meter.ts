import type { SalesMeter } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { observed } from "@/lib/admetos/observability";
import { currentTarget } from "./authority";
import { billing, BillingError } from "./client";
import { track } from "./context";
import { collect, free, reserve } from "./receipts";
import {
  closed,
  prepare,
  recordHold,
  settleLocal,
  settleShared,
  stopPlacement,
  type Reservation,
} from "./meter-store";

type Units = { units?: number; ref?: string };
export type Pay = (options?: Units) => Promise<void>;
export type Limits = { count?: number; requestKey?: string };
const pending = (id: string) =>
  new OpError(
    "Check wallet receipt " + id + " before repeating this operation. Settlement is pending.",
    503,
    "admetos",
  );
const due = () => new Date(Date.now() + 60_000);

async function reconcile(m: SalesMeter) {
  try {
    const target = await prisma.$transaction((tx) => currentTarget(tx, m.userId, m));
    const api = billing(target);
    if (m.state === "capturing" && m.units) {
      const id = await collect(api, m, m.price * m.units, m.units);
      await settleShared(m, id);
    } else if (m.state === "releasing" && m.units === 0) {
      await free(api, m);
      await settleShared(m, null);
    } else throw closed();
  } catch {
    const retries = m.retries + 1;
    // A timed out capture can have succeeded. Only replay the exact request.
    // Never contradict it with a release or launch the provider a second time.
    const retry = new Date(Date.now() + Math.min(600_000, 15_000 * 2 ** Math.min(6, retries)));
    await prisma.salesMeter
      .updateMany({
        where: { id: m.id, state: m.state, retries: m.retries },
        data: {
          retries,
          ...(retries >= 12 ? { state: "review", nextCheckAt: null } : { nextCheckAt: retry }),
        },
      })
      .catch(() => undefined);
    throw pending(m.id);
  }
}

async function settle(m: SalesMeter, units: number, ref?: string) {
  if (m.orgId === null) return settleLocal(m, units, ref);
  const data = { state: units ? "capturing" : "releasing", units, ref, nextCheckAt: due() };
  const updated = await prisma.salesMeter.updateMany({
    where: { id: m.id, state: "held", ...(units ? { expiresAt: { gt: new Date() } } : {}) },
    data,
  });
  if (updated.count !== 1) throw closed();
  await reconcile({ ...m, ...data, ref: ref ?? null });
}

async function place(r: Reservation) {
  const { meter, target, p } = await prepare(r);
  if (!target) return meter;
  let held;
  try {
    held = await reserve(billing(target), meter);
  } catch (error) {
    await stopPlacement(meter, error instanceof BillingError && error.known);
    throw error;
  }
  try {
    return await recordHold(meter, held, p!);
  } catch (error) {
    const live = await prisma.salesMeter.findUnique({ where: { id: meter.id } });
    if (live?.state === "held") await settle(live, 0);
    throw error;
  }
}

// One reservation per provider operation. A miss, throw or early return
// frees it. Successful repetitions are combined into one final capture.
// No network call or model inference runs in a database transaction.
export async function metered<T>(
  userId: string,
  action: string,
  price: number,
  execute: (pay: Pay) => Promise<T>,
  opts: Limits = {},
) {
  const { count = 1, requestKey } = opts;
  const ceiling = count * price;
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !Number.isSafeInteger(price) ||
    price < 1 ||
    ceiling > 2147483647 ||
    (requestKey !== undefined && (!requestKey.trim() || requestKey.length > 512))
  )
    throw new OpError("Invalid spending limit.", 400);
  const finish = track(userId, ceiling);
  let m: SalesMeter;
  try {
    m = await observed("scalar.wallet.reserve", () => place({ action, userId, price, ceiling, requestKey }));
  } catch (error) {
    finish();
    throw error;
  }
  let closedOut = false,
    settled = 0;
  const pay: Pay = async ({ units = 1, ref } = {}) => {
    if (closedOut) throw closed();
    if (!Number.isSafeInteger(units) || units < 1 || units > count)
      throw new OpError("The charge exceeds its hold.", 409);
    closedOut = true;
    await observed("scalar.wallet.capture", () => settle(m, units, ref?.slice(0, 160)));
    settled = units * price;
  };
  try {
    return await execute(pay);
  } finally {
    try {
      if (!closedOut) {
        closedOut = true;
        await observed("scalar.wallet.release", () => settle(m, 0));
      }
    } finally {
      finish(settled);
    }
  }
}

export async function retryReceipt(userId: string, id: string, manual = false) {
  const row = await prisma.salesMeter.findFirst({ where: { id, userId } });
  if (!row) throw new OpError("No such wallet receipt.", 404);
  if (row.state === "held" && row.expiresAt.getTime() <= Date.now()) return settle(row, 0);
  if (row.state === "placing" && row.expiresAt.getTime() <= Date.now()) return stopPlacement(row, false);
  if (row.state === "unconfirmed" && row.expiresAt.getTime() + 60_000 <= Date.now()) {
    // Never reached a provider. No capture was issued. Do not claim the
    // remote wallet released it until the platform confirms its own balance.
    await prisma.salesMeter.updateMany({ where: { id, state: "unconfirmed" }, data: { state: "unstarted" } });
    return;
  }
  const manualReview = manual && row.state === "review";
  if (!manualReview && !["capturing", "releasing"].includes(row.state)) return;
  const data = { state: row.units ? "capturing" : "releasing", nextCheckAt: due() };
  const claimed = await prisma.salesMeter.updateMany({
    where: {
      id,
      state: row.state,
      retries: row.retries,
      ...(manualReview ? {} : { nextCheckAt: { lte: new Date() } }),
    },
    data,
  });
  if (claimed.count === 1) await reconcile({ ...row, ...data });
}

export async function sweepMeters(limit = 32) {
  const rows = await prisma.salesMeter.findMany({
    where: {
      OR: [
        { state: { in: ["placing", "held"] }, expiresAt: { lte: new Date() } },
        { state: "unconfirmed", expiresAt: { lte: new Date(Date.now() - 60_000) } },
        { state: { in: ["releasing", "capturing"] }, nextCheckAt: { lte: new Date() } },
      ],
    },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: Math.min(Math.max(1, limit), 100),
    select: { id: true, userId: true },
  });
  let failures = 0;
  for (let i = 0; i < rows.length; i += 4) {
    const outcomes = await Promise.allSettled(
      rows.slice(i, i + 4).map((row) => retryReceipt(row.userId, row.id)),
    );
    failures += outcomes.filter((x) => x.status === "rejected").length;
  }
  return { checked: rows.length, failures };
}
