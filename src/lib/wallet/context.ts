import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { OpError } from "@/lib/op-error";

// Only server entry points set these. Never take the actor, job or budget
// from a tool argument. A nested operation must keep its original authority.
export type Principal =
  | { userId: string; actor: string; surface: "internal" | "mcp" | "human" }
  | {
      surface: "job";
      job: "campaigns" | "replies" | "mentions" | "research" | "autopilot" | "radar" | "signals";
      userId?: string;
    };
const source = new AsyncLocalStorage<Principal>();
export function withMeterPrincipal<T>(p: Principal, fn: () => T) {
  return source.getStore() ? fn() : source.run(p, fn);
}
export function backgroundWork<T>(
  job: Extract<Principal, { surface: "job" }>["job"],
  fn: () => T,
  userId?: string,
) {
  return withMeterPrincipal({ surface: "job", job, userId }, fn);
}
export function principal(userId: string) {
  const p = source.getStore();
  if (p?.userId && p.userId !== userId) throw new OpError("The billing workspace changed.", 403);
  return p;
}
export const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// Attribution is per invocation, never a difference between two reads of a
// shared balance. Parallel agents and unrelated top-ups cannot affect it.
export type Allocation = { planId: string; category: string; windowStart?: Date | null };
const observed = new AsyncLocalStorage<{
  userId: string;
  units: number;
  ceiling: number;
  allocation?: Allocation;
}>();
export const currentAllocation = () => observed.getStore()?.allocation;
export async function measureSpend<T>(
  userId: string,
  ceiling: number,
  fn: () => Promise<T>,
  report: (units: number) => void,
  allocation?: Allocation,
) {
  if (observed.getStore()) throw new OpError("Nested plan execution is unavailable.", 409);
  const meter = { userId, ceiling, units: 0, allocation };
  try {
    return await observed.run(meter, fn);
  } finally {
    report(meter.units);
  }
}
export function track(userId: string, ceiling: number) {
  const meter = observed.getStore();
  if (!meter) return () => {};
  if (meter.userId !== userId || meter.ceiling - meter.units < ceiling)
    throw new OpError("This action exceeds the approved allocation.", 403);
  // Reserve synchronously, before the first await across concurrent branches.
  meter.units += ceiling;
  let complete = false;
  return (actual = 0) => {
    if (!complete) {
      meter.units += actual - ceiling;
      complete = true;
    }
  };
}
