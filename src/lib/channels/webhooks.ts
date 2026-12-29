// Signed outbound webhooks (Card 0020, gap row 51). Endpoint CRUD for a human
// session, a test ping, the delivery log, and the drain the Inngest cron runs.
//
// Wire contract for receivers:
//   POST <url>  Content-Type: application/json
//   Scalar-Event:     the event name (lead.created, reply.received, ...)
//   Scalar-Delivery:  the WebhookDelivery id (stable across retries: dedupe on it)
//   Scalar-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>
// A 2xx marks the delivery done. Anything else retries on RETRY_OFFSETS_MS
// (7 retries across 24h), then the delivery is given up.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { clampListLimit } from "@/lib/crm-operations";
import { resolvesToPublicIp, safeHttpUrl } from "@/lib/ssrf";
import { open, seal } from "@/lib/outreach/secret-box";
import { EVENT_TYPES, type EventType } from "@/lib/outreach/events";

export const MAX_ENDPOINTS = 10;
/**
 * Retry schedule, as offsets from when the event was queued: the first try is
 * immediate, then 7 retries at 1m, 5m, 30m, 2h, 6h, 12h and 24h. After the
 * retry at 24h fails the delivery is given up (8 tries in all, ending at 24h).
 */
export const RETRY_OFFSETS_MS = [
  60_000, // 1m
  5 * 60_000, // 5m
  30 * 60_000, // 30m
  2 * 3_600_000, // 2h
  6 * 3_600_000, // 6h
  12 * 3_600_000, // 12h
  24 * 3_600_000, // 24h
] as const;
export const MAX_RETRIES = RETRY_OFFSETS_MS.length;
export const MAX_ATTEMPTS = MAX_RETRIES + 1;
const DELIVERY_TIMEOUT_MS = 10_000;
const DRAIN_BATCH = 100;

/* ------------------------------ Pure parts ------------------------------ */

export function signPayload(secret: string, body: string, unixSeconds: number): string {
  const v1 = createHmac("sha256", secret).update(`${unixSeconds}.${body}`).digest("hex");
  return `t=${unixSeconds},v1=${v1}`;
}

/** Receiver-side check (also what our tests use): constant time, with a clock tolerance. */
export function verifySignature(
  secret: string,
  body: string,
  header: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
): boolean {
  const parts: Record<string, string> = {};
  for (const p of header.split(",")) {
    const i = p.indexOf("=");
    if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1 || !/^[0-9a-f]+$/i.test(parts.v1)) return false;
  if (Math.abs(nowSeconds - t) > toleranceSeconds) return false;
  const expected = Buffer.from(signPayload(secret, body, t).split("v1=")[1], "hex");
  const got = Buffer.from(parts.v1, "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/**
 * When to try again after `attemptsMade` failed tries, or null to give up.
 * attemptsMade counts the try that just failed (1 after the first try). The
 * slot is measured from `queuedAt`; a drain that runs late never schedules a
 * retry in the past.
 */
export function nextAttemptAfter(attemptsMade: number, queuedAt: Date, now: Date): Date | null {
  if (attemptsMade >= MAX_ATTEMPTS) return null;
  const slot = queuedAt.getTime() + RETRY_OFFSETS_MS[Math.max(0, attemptsMade - 1)];
  return new Date(Math.max(slot, now.getTime()));
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

function validateEvents(events: string[] | undefined): EventType[] {
  const list = [...new Set(events ?? [])];
  for (const e of list) {
    if (!(EVENT_TYPES as readonly string[]).includes(e)) throw new OpError(`Unknown event "${e}". Known: ${EVENT_TYPES.join(", ")}`, 400);
  }
  return list as EventType[];
}

function validateUrl(raw: string): string {
  const u = safeHttpUrl(raw);
  if (!u) throw new OpError("The webhook URL must be a public https:// address.", 400);
  return u.toString();
}

/* --------------------------------- CRUD --------------------------------- */

const endpointSelect = { id: true, url: true, events: true, active: true, createdAt: true } as const;

export function listWebhookEndpoints(userId: string) {
  return prisma.webhookEndpoint.findMany({ where: { userId }, select: endpointSelect, orderBy: { createdAt: "desc" } });
}

/** Create an endpoint. The returned `secret` is shown exactly once; only the sealed form is stored. */
export async function createWebhookEndpoint(userId: string, input: { url: string; events?: string[] }) {
  const url = validateUrl(input.url);
  const events = validateEvents(input.events);
  const count = await prisma.webhookEndpoint.count({ where: { userId } });
  if (count >= MAX_ENDPOINTS) throw new OpError(`You can have up to ${MAX_ENDPOINTS} webhook endpoints.`, 409);
  const secret = generateWebhookSecret();
  const row = await prisma.webhookEndpoint.create({ data: { userId, url, events, secret: seal(secret) }, select: endpointSelect });
  return { ...row, secret };
}

async function ownedEndpoint(userId: string, id: string) {
  const row = await prisma.webhookEndpoint.findUnique({ where: { id } });
  if (!row || row.userId !== userId) throw new OpError("Webhook endpoint not found", 404);
  return row;
}

export async function updateWebhookEndpoint(userId: string, id: string, input: { url?: string; events?: string[]; active?: boolean }) {
  await ownedEndpoint(userId, id);
  return prisma.webhookEndpoint.update({
    where: { id },
    data: {
      ...(input.url !== undefined ? { url: validateUrl(input.url) } : {}),
      ...(input.events !== undefined ? { events: validateEvents(input.events) } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
    },
    select: endpointSelect,
  });
}

export async function deleteWebhookEndpoint(userId: string, id: string) {
  await ownedEndpoint(userId, id);
  await prisma.webhookEndpoint.delete({ where: { id } });
  return { id, deleted: true };
}

/** Queue a `ping` delivery to one endpoint and try it right away. */
export async function sendTestPing(userId: string, id: string, fetcher?: Fetcher) {
  await ownedEndpoint(userId, id);
  const payload = { event: "ping", createdAt: new Date().toISOString(), data: { message: "Test ping from Scalar." } };
  const row = await prisma.webhookDelivery.create({
    data: { endpointId: id, event: "ping", payload, nextAttemptAt: new Date() },
    select: { id: true },
  });
  await deliverDueWebhooks({ deliveryId: row.id, fetcher });
  const after = await prisma.webhookDelivery.findUnique({ where: { id: row.id }, select: deliverySelect });
  return after ? { ...after, state: deliveryState(after) } : null;
}

const deliverySelect = {
  id: true,
  endpointId: true,
  event: true,
  attempts: true,
  nextAttemptAt: true,
  deliveredAt: true,
  lastStatus: true,
  lastError: true,
  createdAt: true,
} as const;

/** Delivery log, newest first. Never includes secrets; payload only when asked. */
export async function listWebhookDeliveries(
  userId: string,
  opts: { endpointId?: string; limit?: number; includePayload?: boolean } = {},
) {
  if (opts.endpointId) await ownedEndpoint(userId, opts.endpointId);
  const rows = await prisma.webhookDelivery.findMany({
    where: { endpoint: { userId }, ...(opts.endpointId ? { endpointId: opts.endpointId } : {}) },
    select: { ...deliverySelect, ...(opts.includePayload ? { payload: true } : {}) },
    orderBy: { createdAt: "desc" },
    take: clampListLimit(opts.limit),
  });
  return rows.map((r) => ({ ...r, state: deliveryState(r) }));
}

export function deliveryState(r: { deliveredAt: Date | null; nextAttemptAt: Date | null }): "delivered" | "pending" | "failed" {
  if (r.deliveredAt) return "delivered";
  return r.nextAttemptAt ? "pending" : "failed";
}

/* --------------------------------- Drain -------------------------------- */

type Fetcher = typeof fetch;

/** POST one delivery. Returns the HTTP status (0 when it never reached a server) and an error text. */
async function post(url: string, secret: string, d: { id: string; event: string; payload: unknown }, fetcher: Fetcher) {
  const safe = safeHttpUrl(url);
  if (!safe) return { status: 0, error: "URL is not a public https address" };
  if (!(await resolvesToPublicIp(safe.hostname))) return { status: 0, error: "Host resolves to a private address" };
  const body = JSON.stringify(d.payload);
  try {
    const res = await fetcher(safe.toString(), {
      method: "POST",
      // A redirect could point at an internal host the guard never saw.
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Scalar-Webhooks/1",
        "Scalar-Event": d.event,
        "Scalar-Delivery": d.id,
        "Scalar-Signature": signPayload(secret, body, Math.floor(Date.now() / 1000)),
      },
      body,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    return { status: res.status, error: res.ok ? null : `HTTP ${res.status}` };
  } catch (e) {
    return { status: 0, error: e instanceof Error ? e.message.slice(0, 300) : "Request failed" };
  }
}

/** Send every due delivery once. Called by the deliverWebhooks cron (every minute). */
export async function deliverDueWebhooks(opts: { now?: Date; fetcher?: Fetcher; deliveryId?: string } = {}) {
  const now = opts.now ?? new Date();
  const fetcher = opts.fetcher ?? fetch;
  const due = await prisma.webhookDelivery.findMany({
    where: opts.deliveryId ? { id: opts.deliveryId, deliveredAt: null } : { deliveredAt: null, nextAttemptAt: { lte: now } },
    include: { endpoint: { select: { url: true, secret: true, active: true } } },
    orderBy: { nextAttemptAt: "asc" },
    take: DRAIN_BATCH,
  });

  let delivered = 0;
  let failed = 0;
  for (const d of due) {
    // Claim the row: push nextAttemptAt out so an overlapping run skips it.
    const claim = await prisma.webhookDelivery.updateMany({
      where: { id: d.id, deliveredAt: null, nextAttemptAt: d.nextAttemptAt },
      data: { nextAttemptAt: new Date(now.getTime() + 5 * 60_000) },
    });
    if (claim.count === 0) continue;

    const attempts = d.attempts + 1;
    if (!d.endpoint.active) {
      await prisma.webhookDelivery.update({ where: { id: d.id }, data: { nextAttemptAt: null, lastError: "Endpoint is turned off" } });
      failed++;
      continue;
    }
    let secret: string;
    try {
      secret = open(d.endpoint.secret);
    } catch {
      await prisma.webhookDelivery.update({ where: { id: d.id }, data: { attempts, nextAttemptAt: null, lastError: "Signing secret unreadable" } });
      failed++;
      continue;
    }
    const r = await post(d.endpoint.url, secret, d, fetcher);
    if (r.status >= 200 && r.status < 300) {
      await prisma.webhookDelivery.update({
        where: { id: d.id },
        data: { attempts, deliveredAt: new Date(), nextAttemptAt: null, lastStatus: r.status, lastError: null },
      });
      delivered++;
    } else {
      await prisma.webhookDelivery.update({
        where: { id: d.id },
        data: { attempts, nextAttemptAt: nextAttemptAfter(attempts, d.createdAt, now), lastStatus: r.status || null, lastError: r.error },
      });
      failed++;
    }
  }
  return { picked: due.length, delivered, failed };
}
