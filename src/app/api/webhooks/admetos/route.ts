import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  checkSignature,
  consumerConfig,
  MAX_BODY_BYTES,
  openSecret,
  parseEnvelope,
  peekOrg,
  secretAad,
  WEBHOOK_SIGNATURE_HEADER,
} from "@/lib/admetos/bus";
import { applyInboundEvent } from "@/lib/admetos/intake";
import { TRACEPARENT_HEADER, withTraceparent } from "@/lib/admetos/trace";

// POST /api/webhooks/admetos - deliveries from the Admetos event bus.
//
// Off (404) unless the bus and ADMETOS_WEBHOOK_SECRET_KEY are configured. The
// signature is checked against the secrets of the delivering org's own
// subscriptions (src/lib/admetos/subscriptions.ts); every refusal is a bare
// 401, so a caller learns nothing about which part failed. A verified event
// for an org no workspace maps to, or of a type Scalar does not act on, is
// acknowledged and ignored. See docs/admetos.md.

export const runtime = "nodejs";

// Runs inside the delivery's trace (the bus's traceparent header), so the
// contact events this delivery causes join it.
export function POST(req: NextRequest) {
  return withTraceparent(req.headers.get(TRACEPARENT_HEADER), () => handle(req));
}

async function handle(req: NextRequest) {
  const cfg = consumerConfig();
  if (!cfg) return new NextResponse(null, { status: 404 });

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new NextResponse(null, { status: 413 });
  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return new NextResponse(null, { status: 413 });

  const unauthorized = () => new NextResponse(null, { status: 401 });
  const orgId = peekOrg(raw);
  if (!orgId) return unauthorized();
  const header = req.headers.get(WEBHOOK_SIGNATURE_HEADER);
  const subs = await prisma.admetosSubscription.findMany({
    where: { orgId },
    select: { subscriptionId: true, sealedSecret: true },
  });
  const secrets = subs
    .map((s) => openSecret(cfg.secretKey, s.sealedSecret, secretAad(orgId, s.subscriptionId)))
    .filter((s): s is string => s !== null);
  if (secrets.length === 0 || checkSignature(secrets, raw, header) !== "ok") return unauthorized();

  const envelope = parseEnvelope(raw);
  if (!envelope) return unauthorized();

  const workspace = await prisma.admetosWorkspace.findUnique({
    where: { issuer_orgId: { issuer: cfg.issuer, orgId } },
    select: { workspaceId: true },
  });
  if (!workspace) return NextResponse.json({ ok: true, status: "ignored" });

  try {
    const result = await applyInboundEvent(prisma, cfg, envelope, workspace.workspaceId);
    return NextResponse.json({ ok: true, status: result.status });
  } catch (e) {
    console.error(`[admetos] could not apply ${envelope.type} ${envelope.id}`, e);
    // The bus retries a 5xx; the dedupe row rolled back with the effect.
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
