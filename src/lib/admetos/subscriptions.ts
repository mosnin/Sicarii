/**
 * Scalar's subscriptions on the Admetos bus. The bus delivers only to
 * subscriptions created through its API (`POST /v1/subscriptions`, scope
 * `events:subscribe`), per org; the signing secret comes back once and is
 * kept sealed (AES-256-GCM under ADMETOS_WEBHOOK_SECRET_KEY, additional data
 * `<org>/<subscription>`).
 *
 * The daily job preserves any paused, disabled or ambiguous subscription
 * for operator review. For active subscriptions, it stores the replacement
 * before retiring a duplicate or a moved endpoint.
 */

import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";

import { siteOrigin } from "./config";
import {
  machineToken,
  openSecret,
  secretAad,
  sealSecret,
  timedFetch,
  TokenCache,
  type BusDeps,
  type ConsumerConfig,
} from "./bus";
import { CONSUMED_EVENT_TYPES } from "./intake";

export const EVENTS_WEBHOOK_PATH = "/api/webhooks/admetos";

/** Where the bus delivers. ADMETOS_EVENTS_WEBHOOK_URL overrides the site origin. */
export function webhookEndpoint(env: Record<string, string | undefined> = process.env): string {
  const raw = env.ADMETOS_EVENTS_WEBHOOK_URL?.trim();
  if (raw) {
    try {
      return new URL(raw).toString();
    } catch {
      // fall through to the site origin
    }
  }
  return `${siteOrigin(env)}${EVENTS_WEBHOOK_PATH}`;
}

const subscription = z.object({
  id: z.string().regex(/^sub_[A-Za-z0-9_-]+$/),
  filter: z.string().min(1),
  endpoint: z.string().min(1),
});
const count = z.number().int().min(0).max(2_147_483_647);
const listed = z.object({
  subscriptions: z
    .array(
      subscription.extend({
        status: z.enum(["active", "disabled", "paused"]),
        quiet: z.unknown().optional(),
        consecutiveFailures: count.optional(),
        lag: z.object({ held: count, inFlight: count }).optional(),
      }),
    )
    .max(500),
});
type Remote = z.infer<typeof listed>["subscriptions"][number];
type Held = { subscriptionId: string; filter: string; endpoint: string; sealedSecret: string };
const relevant = (r: { filter: string }) => CONSUMED_EVENT_TYPES.some((t) => t === r.filter);

function readable(cfg: ConsumerConfig, orgId: string, row: Held) {
  return !!openSecret(cfg.secretKey, row.sealedSecret, secretAad(orgId, row.subscriptionId));
}

export function localCoverage(
  cfg: ConsumerConfig | null,
  orgId: string,
  rows: Held[],
  endpoint = webhookEndpoint(),
) {
  const required = CONSUMED_EVENT_TYPES.length;
  if (!cfg) return { required, readable: 0, extra: 0, configured: false };
  const ours = rows.filter(relevant);
  const filters = new Set(
    ours.filter((r) => r.endpoint === endpoint && readable(cfg, orgId, r)).map((r) => r.filter),
  );
  return { required, readable: filters.size, extra: ours.length - filters.size, configured: true };
}

export type EnsureResult =
  | { ok: false; reason: string }
  | { ok: true; kept: string[]; created: string[]; removed: string[] };

async function call(
  cfg: ConsumerConfig,
  deps: BusDeps,
  token: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<Response> {
  return timedFetch(deps.fetch, `${cfg.eventsUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

const tokens = new TokenCache();

async function inventory(cfg: ConsumerConfig, orgId: string, deps: BusDeps) {
  const tok = await machineToken(cfg, orgId, "events:subscribe", deps);
  if (!tok.ok) return { ok: false as const, reason: "Subscription scope unavailable." };
  const response = await call(cfg, deps, tok.token, "GET", "/v1/subscriptions");
  if (!response.ok) return { ok: false as const, reason: `list: HTTP ${response.status}` };
  const result = listed.safeParse(await response.json());
  if (
    !result.success ||
    new Set(result.data.subscriptions.map((r) => r.id)).size !== result.data.subscriptions.length
  )
    return { ok: false as const, reason: "Unexpected subscription list." };
  return { ok: true as const, token: tok.token, subscriptions: result.data.subscriptions };
}

function matches(cfg: ConsumerConfig, orgId: string, row: Held | undefined, sub: Remote) {
  return row && row.filter === sub.filter && row.endpoint === sub.endpoint && readable(cfg, orgId, row);
}

export type SubscriptionCheck = {
  required: number;
  active: number;
  paused: number;
  disabled: number;
  unmatched: number;
  repeated: number;
  failing: number;
  held: number | null;
  inFlight: number | null;
};

// Only aggregate counts leave this module. The second access check happens
// after the external request, before a result can be shown to the operator.
export async function inspectSubscriptions(
  cfg: ConsumerConfig,
  orgId: string,
  readLocal: () => Promise<Held[]>,
  opts: { deps?: BusDeps; endpoint?: string } = {},
): Promise<SubscriptionCheck | null> {
  const deps = opts.deps ?? { fetch, now: Date.now, cache: tokens };
  const endpoint = opts.endpoint ?? webhookEndpoint();
  const inv = await inventory(cfg, orgId, deps).catch(() => null);
  if (!inv?.ok) return null;
  const held = await readLocal();
  const ids = new Map(held.map((h) => [h.subscriptionId, h]));
  const remote = inv.subscriptions.filter(relevant);
  const known = remote.every((s) => s.lag !== undefined);
  const active = new Set<string>();
  const result: SubscriptionCheck = {
    required: CONSUMED_EVENT_TYPES.length,
    active: 0,
    paused: 0,
    disabled: 0,
    unmatched: 0,
    repeated: 0,
    failing: 0,
    held: known ? 0 : null,
    inFlight: known ? 0 : null,
  };
  for (const sub of remote) {
    if (sub.lag && result.held !== null && result.inFlight !== null) {
      result.held += sub.lag.held;
      result.inFlight += sub.lag.inFlight;
    }
    if (sub.consecutiveFailures) result.failing++;
    if (sub.status !== "active") result[sub.status]++;
    if (sub.quiet !== undefined || sub.endpoint !== endpoint || !matches(cfg, orgId, ids.get(sub.id), sub))
      result.unmatched++;
    else if (sub.status === "active") {
      if (active.has(sub.filter)) result.repeated++;
      active.add(sub.filter);
    }
  }
  result.active = active.size;
  return result;
}

export async function ensureSubscriptions(
  db: PrismaClient,
  cfg: ConsumerConfig,
  orgId: string,
  opts: { deps?: BusDeps; endpoint?: string } = {},
): Promise<EnsureResult> {
  const deps = opts.deps ?? { fetch, now: Date.now, cache: tokens };
  const endpoint = opts.endpoint ?? webhookEndpoint();
  try {
    const held = (
      await db.admetosSubscription.findMany({
        where: { orgId },
        select: { subscriptionId: true, filter: true, endpoint: true, sealedSecret: true },
      })
    ).filter(relevant);
    const inv = await inventory(cfg, orgId, deps);
    if (!inv.ok) return inv;
    const remote = inv.subscriptions.filter(relevant);
    const ids = new Map(held.map((h) => [h.subscriptionId, h]));
    const kept: string[] = [],
      created: string[] = [],
      removed: string[] = [];
    const replace = new Set<string>();
    const blocked: string[] = [];
    for (const filter of CONSUMED_EVENT_TYPES) {
      const rows = remote.filter((s) => s.filter === filter);
      // An intervention for one filter must not prevent missing membership
      // and revocation feeds from being set up for other types.
      const uncertain = rows.some((sub) => {
        const row = ids.get(sub.id);
        return (
          sub.status !== "active" ||
          sub.quiet !== undefined ||
          (row ? !matches(cfg, orgId, row, sub) : sub.endpoint !== endpoint)
        );
      });
      if (uncertain) {
        blocked.push(filter);
        continue;
      }
      const current = rows.find((s) => ids.has(s.id) && s.endpoint === endpoint);
      if (current) kept.push(current.id);
      else {
        const res = await call(cfg, deps, inv.token, "POST", "/v1/subscriptions", { filter, endpoint });
        if (!res.ok) return { ok: false, reason: `create ${filter}: HTTP ${res.status}` };
        const made = subscription.extend({ secret: z.string().min(1) }).safeParse(await res.json());
        if (
          !made.success ||
          made.data.endpoint !== endpoint ||
          made.data.filter !== filter ||
          inv.subscriptions.some((s) => s.id === made.data.id) ||
          created.includes(made.data.id)
        )
          return { ok: false, reason: `create ${filter}: unexpected receipt` };
        const { id, secret } = made.data;
        await db.admetosSubscription.create({
          data: {
            orgId,
            subscriptionId: id,
            filter,
            endpoint,
            sealedSecret: sealSecret(cfg.secretKey, secret, secretAad(orgId, id)),
          },
        });
        created.push(id);
      }
      // No subscription with held or in-flight deliveries may be retired.
      // Older servers without lag data cannot give that assurance.
      for (const sub of rows) {
        if (sub === current) continue;
        if (!sub.lag || sub.lag.held || sub.lag.inFlight || sub.consecutiveFailures) {
          blocked.push(filter);
          continue;
        }
        replace.add(sub.id);
      }
    }

    // Recheck the remote record just before cleanup. Do not remove
    // subscriptions that were disabled, moved or acquired deliveries.
    if (replace.size) {
      const fresh = await inventory(cfg, orgId, deps);
      if (!fresh.ok) return fresh;
      for (const id of replace) {
        const sub = fresh.subscriptions.find((s) => s.id === id);
        const old = remote.find((s) => s.id === id)!;
        const replacement = fresh.subscriptions.some(
          (s) =>
            s.filter === old.filter &&
            s.endpoint === endpoint &&
            s.status === "active" &&
            (kept.includes(s.id) || created.includes(s.id)),
        );
        if (
          !sub ||
          sub.status !== "active" ||
          sub.endpoint !== old.endpoint ||
          sub.filter !== old.filter ||
          !replacement ||
          sub.quiet !== undefined ||
          !sub.lag ||
          sub.lag.held ||
          sub.lag.inFlight ||
          sub.consecutiveFailures
        ) {
          blocked.push(old.filter);
          continue;
        }
        const del = await call(
          cfg,
          deps,
          fresh.token,
          "DELETE",
          `/v1/subscriptions/${encodeURIComponent(id)}`,
        );
        if (!del.ok && del.status !== 404)
          return { ok: false, reason: `remove ${old.filter}: HTTP ${del.status}` };
        await db.admetosSubscription.deleteMany({ where: { orgId, subscriptionId: id } });
        removed.push(id);
      }
    }
    // Forget a local key only when a complete, valid list omits it.
    for (const h of held) {
      if (inv.subscriptions.some((s) => s.id === h.subscriptionId)) continue;
      await db.admetosSubscription.deleteMany({ where: { orgId, subscriptionId: h.subscriptionId } });
      removed.push(h.subscriptionId);
    }
    if (blocked.length)
      return { ok: false, reason: "Review subscriptions for " + [...new Set(blocked)].join(", ") };
    return { ok: true, kept, created, removed };
  } catch {
    return { ok: false, reason: "Could not reconcile subscriptions. Check Events and local storage." };
  }
}

/** Every org a workspace is mapped to under the configured issuer. */
export async function mappedOrgs(db: PrismaClient, cfg: ConsumerConfig): Promise<string[]> {
  const rows = await db.admetosWorkspace.findMany({
    where: { issuer: cfg.issuer, endedAt: null },
    select: { orgId: true },
  });
  return [...new Set(rows.map((r) => r.orgId))];
}
