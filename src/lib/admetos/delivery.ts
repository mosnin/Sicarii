/**
 * Delivery guarantees for what Scalar publishes to the Admetos bus (Admetos
 * ADR 0060), copied from Admetos contracts (`delivery.ts`) because the
 * platform packages are not installable here. Pure: how the outbox reads the
 * bus's answer, the retry schedule, and the shape a dead letter is listed in.
 * tests/admetos-delivery.test.ts checks the copy against the vendored
 * conformance kit's own, and runs the kit's delivery rules over the outbox.
 */

/** What one publish attempt came to. */
export type PublishVerdict = "published" | "retry" | "dead";

/**
 * The bus's answer to `POST /v1/events`, or a network failure (`status` null). 2xx is published; 400, 403, 404, 422
 * and the 429 `unlinked_budget` refusal are final; a network failure, 401 (mint a new token), 408, 409, 425, any other
 * 429 and every 5xx are retried.
 */
export function publishVerdict(status: number | null, body?: unknown): PublishVerdict {
  if (status === null) return "retry";
  if (status >= 200 && status < 300) return "published";
  const code = body && typeof body === "object" ? (body as { code?: unknown }).code : undefined;
  if (status === 429) return code === "unlinked_budget" ? "dead" : "retry";
  if (status === 401 || status === 408 || status === 409 || status === 425 || status >= 500) return "retry";
  return "dead";
}

/** The contract's schedule: 8 attempts, 30 seconds doubling, capped at an hour, an 11 minute lease, 10 second calls. */
export const DELIVERY_POLICY = Object.freeze({
  maxAttempts: 8,
  baseDelayMs: 30_000,
  maxDelayMs: 60 * 60_000,
  leaseMs: 11 * 60_000,
  callTimeoutMs: 10_000,
});

/** The wait before the next attempt after `attempts` failed ones. */
export function retryDelayMs(attempts: number): number {
  const n = Math.max(1, Math.floor(attempts));
  return Math.min(DELIVERY_POLICY.baseDelayMs * 2 ** (n - 1), DELIVERY_POLICY.maxDelayMs);
}

/** How long a dead letter is kept for an operator to read or redrive. */
export const DEAD_LETTER_RETENTION_MS = 30 * 86_400_000;

/** A dead letter as an operator reads it (contract `DeadLetter`): never the envelope's data. */
export interface DeadLetter {
  eventId: string;
  type: string;
  subject?: string;
  orgid: string;
  attempts: number;
  error: string;
  failedAt: number;
  redrivenAt?: number;
}
