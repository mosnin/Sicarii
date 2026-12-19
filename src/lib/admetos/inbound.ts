/**
 * One delivery from the Admetos event bus, from raw bytes to an answer
 * (POST /api/webhooks/admetos). Against a Prisma client passed in, so the
 * whole path, signature included, runs offline in tests.
 *
 * The signature is checked against the secrets of the delivering org's own
 * subscriptions (subscriptions.ts); every refusal is a bare 401, so a caller
 * learns nothing about which part failed. A verified event for an org no
 * workspace maps to, or of a type Scalar does not act on, is acknowledged and
 * ignored. Member events go to members.ts, TellMe responses to intake.ts.
 * A retired signing key (ADR 0028) is refused at once, before anything else.
 */

import type { PrismaClient } from "@/generated/prisma/client";

import { checkSignature, MAX_BODY_BYTES, openSecret, parseEnvelope, peekOrg, secretAad, type ConsumerConfig } from "./bus";
import { applyInboundEvent, TELLME_RESPONSE_SUBMITTED } from "./intake";
import { applyMemberEvent, isMemberEvent, readRetiredKey } from "./members";
import { retireSigningKey } from "./tokens";

export type Delivery = { status: 200; result: string } | { status: 401 | 413 };

export async function receiveDelivery(
  db: PrismaClient,
  cfg: ConsumerConfig,
  raw: string,
  signature: string | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<Delivery> {
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return { status: 413 };
  // Unsigned until checked: the org only says whose secrets to try.
  const orgId = peekOrg(raw);
  if (!orgId) return { status: 401 };
  const subs = await db.admetosSubscription.findMany({
    where: { orgId },
    select: { subscriptionId: true, sealedSecret: true, filter: true },
  });
  const secrets = (filter?: string) => subs
    .filter(s => !filter || s.filter === filter)
    .map((s) => openSecret(cfg.secretKey, s.sealedSecret, secretAad(orgId, s.subscriptionId)))
    .filter((s): s is string => s !== null);
  const keys = secrets();
  if (keys.length === 0 || checkSignature(keys, raw, signature, nowSeconds) !== "ok") return { status: 401 };

  const envelope = parseEnvelope(raw);
  if (!envelope) return { status: 401 };

  // An attribution grant must arrive on the dedicated form subscription.
  if (envelope.type === TELLME_RESPONSE_SUBMITTED && "attribution" in envelope.data) {
    const scoped = secrets(envelope.type);
    if (!scoped.length || checkSignature(scoped, raw, signature, nowSeconds) !== "ok") return { status: 401 };
  }

  const retired = readRetiredKey(envelope);
  if (retired) {
    await retireSigningKey(db, retired);
    return { status: 200, result: "applied" };
  }

  const workspace = await db.admetosWorkspace.findUnique({
    where: { issuer_orgId: { issuer: cfg.issuer, orgId } },
    select: { workspaceId: true, endedAt: true },
  });
  // A member event for an org no workspace stands for yet still records the
  // person's membership version, so a later, older sign-in cannot undo it.
  if ((!workspace || workspace.endedAt) && !isMemberEvent(envelope.type)) return { status: 200, result: "ignored" };

  const result = isMemberEvent(envelope.type)
    ? await applyMemberEvent(db, cfg.issuer, envelope, workspace?.workspaceId ?? null)
    : await applyInboundEvent(db, cfg, envelope, workspace!.workspaceId);
  return { status: 200, result: result.status };
}
