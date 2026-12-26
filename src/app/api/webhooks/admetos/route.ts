import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { consumerConfig, MAX_BODY_BYTES, parseEnvelope, WEBHOOK_SIGNATURE_HEADER } from "@/lib/admetos/bus";
import { receiveDelivery } from "@/lib/admetos/inbound";
import { currentTraceparent, TRACEPARENT_HEADER, traceIdOf } from "@/lib/admetos/trace";
import { observed } from "@/lib/admetos/observability";

// POST /api/webhooks/admetos - deliveries from the Admetos event bus.
//
// Off (404) unless the bus and ADMETOS_WEBHOOK_SECRET_KEY are configured.
// Verification and dispatch live in src/lib/admetos/inbound.ts: every refusal
// is a bare 401; TellMe responses become contacts, Accounts member events
// end or change a person's access to the mapped workspace. See
// docs/admetos.md.

export const runtime = "nodejs";

// Runs inside the delivery's trace (the bus's traceparent header), so the
// contact events this delivery causes join it.
export function POST(req: NextRequest) {
  return observed("scalar.events.receive", () => handle(req), req.headers.get(TRACEPARENT_HEADER), 5);
}

async function handle(req: NextRequest) {
  const cfg = consumerConfig();
  if (!cfg) return new NextResponse(null, { status: 404 });

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new NextResponse(null, { status: 413 });
  const raw = await req.text();

  try {
    const delivery = await receiveDelivery(prisma, cfg, raw, req.headers.get(WEBHOOK_SIGNATURE_HEADER));
    if (delivery.status !== 200) return new NextResponse(null, { status: delivery.status });
    return NextResponse.json({ ok: true, status: delivery.result });
  } catch (e) {
    const envelope = parseEnvelope(raw);
    console.error(`[admetos] could not apply ${envelope?.type ?? "event"} ${envelope?.id ?? ""} trace=${traceIdOf(currentTraceparent())}`, e);
    // The bus retries a 5xx; the dedupe row rolled back with the effect.
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
