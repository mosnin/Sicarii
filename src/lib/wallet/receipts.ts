import { z } from "zod";
import {
  holdId,
  ledgerId,
  invalid,
  micros,
  platformUnit,
  positiveMicros,
  asMicros,
  type BillingClient,
} from "./client";

const agent = z
  .string()
  .regex(/^agt_[A-Za-z0-9_]{8,64}$/)
  .nullable();
const entry = z.object({
  id: ledgerId,
  app: z.literal("scalar"),
  amountMicros: z.number().int(),
  heldMicros: z.number().int(),
  agentId: agent,
  holdId: holdId.nullable(),
  meter: z.string().nullable(),
  quantity: z.string().nullable(),
  ref: z.string().nullable(),
  kind: z.enum(["capture", "import"]),
});
const hold = z.object({
  id: holdId,
  state: z.enum(["open", "captured", "released", "expired"]),
  amountMicros: positiveMicros,
  capturedMicros: micros,
  remainingMicros: micros,
  agentId: agent,
  meter: z.string(),
  expiresAt: z.string().datetime({ offset: true }),
});
const wallet = z.object({
  orgId: z.string(),
  currency: z.literal("USD"),
  balanceMicros: micros,
  heldMicros: micros,
  availableMicros: micros,
  availableCredits: micros,
});

function parse<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
  const result = schema.safeParse(raw);
  if (!result.success) throw invalid();
  return result.data;
}
function checkBalance(raw: unknown, orgId: string) {
  const row = parse(wallet, raw);
  if (
    row.orgId !== orgId ||
    row.availableMicros !== row.balanceMicros - row.heldMicros ||
    Math.floor(row.availableMicros / platformUnit) !== row.availableCredits
  )
    throw invalid();
  return row;
}
export async function balance(api: BillingClient, orgId: string) {
  return checkBalance(parse(z.object({ wallet }), await api.read()).wallet, orgId);
}
export async function importOnce(api: BillingClient, orgId: string, userId: string, credits: number) {
  const amount = positiveMicros.parse(asMicros(credits));
  const legacyWalletId = z
    .string()
    .max(128)
    .regex(/^[A-Za-z0-9_.-]+$/)
    .parse(userId);
  const request = { idempotencyKey: "scalar.import." + legacyWalletId, legacyWalletId, micros: amount };
  const { entry: e, wallet: updated } = parse(z.object({ entry, wallet }), await api.importBalance(request));
  checkBalance(updated, orgId);
  if (
    e.kind !== "import" ||
    e.amountMicros !== amount ||
    e.heldMicros !== 0 ||
    e.agentId ||
    e.holdId ||
    e.ref !== userId
  )
    throw invalid();
  return e.id;
}

export type Meter = {
  id: string;
  action: string;
  agentId: string | null;
  ceiling: number;
  holdId: string | null;
};
export const validity = 3600;
function checkHold(raw: unknown, m: Meter) {
  const { hold: h } = parse(z.object({ hold }), raw);
  if (
    (m.holdId !== null && h.id !== m.holdId) ||
    h.agentId !== m.agentId ||
    h.amountMicros !== asMicros(m.ceiling) ||
    h.meter !== m.action ||
    h.capturedMicros > h.amountMicros ||
    h.remainingMicros !== (h.state === "open" ? h.amountMicros - h.capturedMicros : 0)
  )
    throw invalid();
  return h;
}
export async function reserve(api: BillingClient, m: Meter) {
  const request = {
    idempotencyKey: "scalar.hold." + m.id,
    meter: m.action,
    micros: positiveMicros.parse(asMicros(m.ceiling)),
    ...(m.agentId ? { agentId: agent.parse(m.agentId) } : {}),
    ttlSeconds: validity,
  };
  const h = checkHold(await api.hold(request), m);
  if (h.capturedMicros !== 0 || h.state !== "open" || Date.parse(h.expiresAt) <= Date.now() + 60_000)
    throw invalid();
  return { holdId: h.id, expiresAt: new Date(h.expiresAt) };
}
export async function collect(api: BillingClient, m: Meter, actual: number, units: number) {
  if (!m.holdId || actual > m.ceiling || !Number.isSafeInteger(units) || units < 1) throw invalid();
  const value = positiveMicros.parse(asMicros(actual));
  const reply = await api.capture(m.holdId, {
    idempotencyKey: "scalar.capture." + m.id,
    meter: m.action,
    micros: value,
    quantity: String(units),
    final: true,
  });
  const { entry: e } = parse(z.object({ entry }), reply);
  const h = checkHold(reply, m);
  if (
    e.kind !== "capture" ||
    e.amountMicros !== -value ||
    e.heldMicros !== -value ||
    e.agentId !== m.agentId ||
    e.holdId !== m.holdId ||
    e.meter !== m.action ||
    e.quantity !== String(units) ||
    h.capturedMicros !== value ||
    h.state !== "captured"
  )
    throw invalid();
  return e.id;
}
export async function free(api: BillingClient, m: Meter) {
  if (!m.holdId) throw invalid();
  const h = checkHold(await api.release(m.holdId), m);
  if ((h.state !== "released" && h.state !== "expired") || h.capturedMicros !== 0) throw invalid();
  return h.state;
}
export async function inspect(api: BillingClient, m: Meter) {
  if (!m.holdId) throw invalid();
  return checkHold(await api.inspect(m.holdId), m);
}
