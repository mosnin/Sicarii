/**
 * Scalar's subscriptions on the Admetos bus. The bus delivers only to
 * subscriptions created through its API (`POST /v1/subscriptions`, scope
 * `events:subscribe`), per org; the signing secret comes back once and is
 * kept sealed (AES-256-GCM under ADMETOS_WEBHOOK_SECRET_KEY, additional data
 * `<org>/<subscription>`).
 *
 * `ensureSubscriptions` is idempotent: it keeps a subscription whose secret it
 * holds and whose endpoint is current, deletes any it cannot verify (secret
 * lost, endpoint moved, duplicates), and creates what is missing. The daily
 * Inngest job runs it for every mapped org (src/inngest/functions.ts).
 */

import type { PrismaClient } from "@/generated/prisma/client";

import { siteOrigin } from "./config";
import {
  machineToken,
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

type Remote = { id: string; filter: string; endpoint: string };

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

export async function ensureSubscriptions(
  db: PrismaClient,
  cfg: ConsumerConfig,
  orgId: string,
  opts: { deps?: BusDeps; endpoint?: string } = {},
): Promise<EnsureResult> {
  const deps = opts.deps ?? { fetch, now: Date.now, cache: tokens };
  const endpoint = opts.endpoint ?? webhookEndpoint();
  try {
    const tok = await machineToken(cfg, orgId, "events:subscribe", deps);
    if (!tok.ok) return { ok: false, reason: tok.outcome.kind === "ok" ? "no token" : tok.outcome.reason };

    const listed = await call(cfg, deps, tok.token, "GET", "/v1/subscriptions");
    if (!listed.ok) return { ok: false, reason: `list: HTTP ${listed.status}` };
    const remote = (((await listed.json()) as { subscriptions?: Remote[] }).subscriptions ?? []).filter((s) =>
      (CONSUMED_EVENT_TYPES as readonly string[]).includes(s.filter),
    );
    const held = await db.admetosSubscription.findMany({ where: { orgId }, select: { subscriptionId: true } });

    const kept: string[] = [];
    const created: string[] = [];
    const removed: string[] = [];

    for (const filter of CONSUMED_EVENT_TYPES) {
      let have = false;
      for (const sub of remote.filter((s) => s.filter === filter)) {
        const mine = held.some((h) => h.subscriptionId === sub.id);
        if (!have && mine && sub.endpoint === endpoint) {
          have = true;
          kept.push(sub.id);
          continue;
        }
        // A subscription whose secret Scalar does not hold delivers events it
        // can only refuse; a duplicate delivers everything twice.
        const del = await call(cfg, deps, tok.token, "DELETE", `/v1/subscriptions/${encodeURIComponent(sub.id)}`);
        if (del.ok || del.status === 404) {
          removed.push(sub.id);
          await db.admetosSubscription.deleteMany({ where: { orgId, subscriptionId: sub.id } });
        }
      }
      if (have) continue;

      const res = await call(cfg, deps, tok.token, "POST", "/v1/subscriptions", { filter, endpoint });
      if (!res.ok) return { ok: false, reason: `create ${filter}: HTTP ${res.status}` };
      const made = (await res.json()) as { id?: string; secret?: string };
      if (!made.id || !made.secret) return { ok: false, reason: `create ${filter}: no id or secret` };
      await db.admetosSubscription.create({
        data: {
          orgId,
          subscriptionId: made.id,
          filter,
          endpoint,
          sealedSecret: sealSecret(cfg.secretKey, made.secret, secretAad(orgId, made.id)),
        },
      });
      created.push(made.id);
    }

    // Rows for subscriptions the bus no longer lists are dead weight.
    const live = new Set([...kept, ...created]);
    for (const h of held) {
      if (!live.has(h.subscriptionId) && !removed.includes(h.subscriptionId)) {
        await db.admetosSubscription.deleteMany({ where: { orgId, subscriptionId: h.subscriptionId } });
        removed.push(h.subscriptionId);
      }
    }
    return { ok: true, kept, created, removed };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** Every org a workspace is mapped to under the configured issuer. */
export async function mappedOrgs(db: PrismaClient, cfg: ConsumerConfig): Promise<string[]> {
  const rows = await db.admetosWorkspace.findMany({ where: { issuer: cfg.issuer, endedAt: null }, select: { orgId: true } });
  return [...new Set(rows.map((r) => r.orgId))];
}
