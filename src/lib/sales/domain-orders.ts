import { z } from "zod";
import { OpError } from "@/lib/op-error";
import type { Caller } from "./work";
import { type Tx, type Order, transact, transition, changed } from "./domain-store";
import { purchaseLimit, standardQuote, register, registrationStatus, currentRegistration } from "./registrar";

import { renewalWindow } from "./domain-queues";

export const domain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/);
export const purchase = z
  .object({
    id: z.string().uuid(),
    domain,
    cents: z.number().int().min(1).max(purchaseLimit),
  })
  .strict();

async function available(tx: Tx, row: Order) {
  if (row.state !== "requested" || row.maxCents !== null)
    throw new OpError("Review the existing registration.", 409);
  const other = await tx.salesDomain.findFirst({
    where: {
      userId: row.userId,
      domain: row.domain,
      id: { not: row.id },
      OR: [{ maxCents: { not: null } }, { state: { notIn: ["requested", "cancelled"] } }],
    },
    select: { id: true },
  });
  if (other)
    throw new OpError("This domain already has a setup or order. Check its status before continuing.", 409);
}

export async function quote(c: Caller, id: string) {
  const name = await transact(c, id, true, async (tx, row) => {
    await available(tx, row);
    return row.domain;
  });
  const offer = await standardQuote(c.userId, name);
  return transact(c, id, true, async (tx, row) => {
    await available(tx, row);
    return offer;
  });
}

function waitUntil(status: string, count: number) {
  if (status === "failed" || status === "succeeded") return null;
  const delay =
    status === "action_required"
      ? 10
      : status === "blocked"
        ? 300
        : Math.min(600, 5 * 2 ** Math.min(7, count));
  return new Date(Date.now() + delay * 1000);
}
export async function buy(c: Caller, input: z.infer<typeof purchase>) {
  const { id, domain, cents } = purchase.parse(input);
  const current = await quote(c, id);
  if (current.domain !== domain || current.cents !== cents)
    throw new OpError("Quote changed. Review again.", 409);
  // The domain decision and audit commit before the single non-refundable POST.
  // Any loss of the response leaves a durable record for a read-only follow-up.
  const claim = await transact(c, id, true, async (tx, row) => {
    await available(tx, row);
    if (row.domain !== domain) throw changed();
    return transition(tx, c, row, "register", {
      state: "registering",
      approvedBy: c.actor,
      maxCents: cents,
      registrationStatus: "unknown",
      nextCheckAt: waitUntil("unknown", 0),
      statusChecks: 0,
    });
  });
  const answer = await register(c.userId, domain, cents);
  return record(c, claim, answer);
}

// Earlier releases could finish DNS or connect an inbox before the
// registrar had reported a final state. Preserve that separate progress.
const hasMailbox = (row: Order) => ["dns", "approved", "provisioning", "connected"].includes(row.state);

async function record(c: Caller, claim: Order, answer: Awaited<ReturnType<typeof register>>) {
  return transact(c, claim.id, true, async (tx, row) => {
    if (row.revision !== claim.revision) throw changed();
    const state = hasMailbox(row)
      ? row.state
      : answer.state === "succeeded"
        ? "registered"
        : answer.state === "failed"
          ? "registration_failed"
          : "check_registration";
    const updated = await transition(tx, c, row, "status", {
      state,
      registrationStatus: answer.state,
      registeredUntil: answer.expiresAt,
      autoRenew: answer.autoRenew,
      nextCheckAt:
        claim.registrationStatus === "succeeded"
          ? new Date(Date.now() + 300_000)
          : waitUntil(answer.state, row.statusChecks),
    });
    return {
      state,
      registrationStatus: answer.state,
      registeredUntil: answer.expiresAt,
      nextCheckAt: updated.nextCheckAt,
    };
  });
}

export async function checkRegistration(c: Caller, id: string) {
  const claim = await transact(c, id, true, async (tx, row) => {
    const renewal =
      row.registrationStatus === "succeeded" &&
      (!row.registeredUntil || +row.registeredUntil <= Date.now() + renewalWindow);
    const previous = hasMailbox(row) && !["succeeded", "failed"].includes(row.registrationStatus ?? "");
    if (
      !row.maxCents ||
      (!renewal && !previous && !["registering", "check_registration"].includes(row.state))
    )
      throw new OpError("No registration awaiting an update.", 409);
    if (row.nextCheckAt && row.nextCheckAt > new Date())
      throw new OpError("Check again after the waiting period.", 429);
    return transition(tx, c, row, "check_registration", {
      state: renewal || hasMailbox(row) ? row.state : "check_registration",
      nextCheckAt: renewal
        ? new Date(Date.now() + 300_000)
        : waitUntil(row.registrationStatus ?? "unknown", row.statusChecks + 1),
      statusChecks: { increment: 1 },
    });
  });
  const answer =
    claim.registrationStatus === "succeeded"
      ? await currentRegistration(c.userId, claim.domain)
      : await registrationStatus(c.userId, claim.domain);
  return record(c, claim, answer);
}
