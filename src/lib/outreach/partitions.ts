import { Prisma } from "@/generated/prisma/client";
import { deliveryLanes } from "@/lib/deployment";

export type DeliveryLane = { count: number; index: number };
export type DeliveryPlan = { count: number; active: number[] };

export function validateLane({ count, index }: DeliveryLane) {
  if (
    !Number.isSafeInteger(count) ||
    deliveryLanes({ SCALAR_DELIVERY_LANES: String(count) }) !== count ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= count
  )
    throw new Error("Invalid delivery lane.");
}

// A registration change must drain first. Do not remap a running
// job to a new set of partitions between Inngest checkpoints.
export function validatePlan(plan: DeliveryPlan, registered: number | null) {
  if (
    !registered ||
    !plan ||
    plan.count !== registered ||
    registered !== deliveryLanes() ||
    !Array.isArray(plan.active) ||
    plan.active.length > registered ||
    new Set(plan.active).size !== plan.active.length
  )
    throw new Error("Delivery configuration changed. Drain mail workers and resync the application.");
  for (const index of plan.active) validateLane({ count: registered, index });
}

export function laneName(queue: string, lane?: DeliveryLane) {
  if (!lane) return queue;
  validateLane(lane);
  if (queue !== "delivery") throw new Error("Only approved mail can use delivery lanes.");
  return lane.count === 1 ? queue : `delivery/${lane.count}/${lane.index}`;
}

// PostgreSQL's hash is used only to distribute load in this database.
// Membership, workspace binding and reservation remain independent.
// The mask works for negative hashes and the power-of-two lane counts.
export function laneNumber(count: number) {
  validateLane({ count, index: 0 });
  return Prisma.sql`(pg_catalog.hashtext(w."workspaceId") & ${count - 1}::int)`;
}

export function inLane(lane?: DeliveryLane) {
  if (!lane) return Prisma.empty;
  validateLane(lane);
  return lane.count === 1 ? Prisma.empty : Prisma.sql`AND ${laneNumber(lane.count)} = ${lane.index}::int`;
}

export function laneLimits(lane: DeliveryLane) {
  validateLane(lane);
  return { tenantLimit: 500, perTenant: 20, attempts: Math.max(500, 2000 / lane.count) };
}
