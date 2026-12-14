// GET  /api/cron/admetos-dead-letters            the outbox's dead letters
// POST /api/cron/admetos-dead-letters {"id": ...} put one back
//
// Admetos ADR 0060: events Scalar could not publish after every attempt, or
// that the bus refused, kept 30 days in the contract's DeadLetter shape
// (event id, type, subject, org, attempts, last error, when; never the
// event's data). An operator act: only the CRON_SECRET bearer, compared in
// constant time, opens it, never a person's session or an agent's key,
// because a redrive republishes on Scalar's machine token. A redrive keeps
// the envelope, so the bus dedupes it if an earlier attempt did land; the
// minute cron sends it.

import { createHash, timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { listDeadLetters, redriveDeadLetter } from "@/lib/admetos/outbox";
import { prisma } from "@/lib/prisma";

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ deadLetters: await listDeadLetters(prisma) });
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { id?: unknown } | null;
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!id || id.length > 200) return NextResponse.json({ error: "Name the event id to redrive" }, { status: 400 });
  const redriven = await redriveDeadLetter(prisma, id);
  return redriven ? NextResponse.json({ id, redriven }) : NextResponse.json({ error: "No dead letter with that id" }, { status: 404 });
}
