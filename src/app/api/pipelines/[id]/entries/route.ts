import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { queueDealEvent, withEvents } from "@/lib/admetos/outbox";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { closedAtFor } from "@/lib/field-operations";

const STAGES = ["NEW", "ENRICHED", "PROSPECTING", "ENGAGING", "REPLYING", "WON", "LOST"] as const;
const CONVO = ["OPEN", "AWAITING_REPLY", "STALLED", "CLOSED"] as const;

async function ownPipeline(id: string, userId: string) {
  const p = await prisma.pipeline.findUnique({ where: { id } });
  return p && p.userId === userId ? p : null;
}

const addSchema = z.object({
  contactIds: z.array(z.string().uuid()).max(500).optional(),
  segmentId: z.string().uuid().optional(),
});

// POST - add contacts (or a whole segment) to the pipeline as NEW entries.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthenticatedUser();
    const { id } = await params;
    if (!(await ownPipeline(id, user.id))) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const parsed = addSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });

    let ids = parsed.data.contactIds ?? [];
    if (parsed.data.segmentId) {
      const seg = await prisma.segment.findUnique({
        where: { id: parsed.data.segmentId },
        include: { members: { select: { contactId: true } } },
      });
      if (seg && seg.userId === user.id) ids = [...ids, ...seg.members.map((m) => m.contactId)];
    }
    if (ids.length === 0) return NextResponse.json({ error: "No contacts to add" }, { status: 400 });

    const owned = await prisma.contact.findMany({ where: { userId: user.id, id: { in: ids } }, select: { id: true } });
    const res = await prisma.pipelineEntry.createMany({
      data: owned.map((c) => ({ userId: user.id, pipelineId: id, contactId: c.id })),
      skipDuplicates: true,
    });
    return NextResponse.json({ added: res.count });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    console.error("POST pipeline entries", e);
    return NextResponse.json({ error: "Failed to add entries" }, { status: 500 });
  }
}

const patchSchema = z.object({
  entryId: z.string().uuid(),
  stage: z.enum(STAGES).optional(),
  dealScore: z.number().int().min(0).max(100).nullable().optional(),
  conversationStatus: z.enum(CONVO).optional(),
  // The deal's value in integer minor units (cents), with its ISO 4217 code.
  // Set together or not at all; null clears both.
  amount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
}).refine((v) => (v.amount === undefined) === (v.currency === undefined) && (v.amount === null) === (v.currency === null), {
  message: "amount and currency are set together",
});

// PATCH - update one entry's stage / deal score / conversation status / value.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthenticatedUser();
    const { id } = await params;
    if (!(await ownPipeline(id, user.id))) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid update" }, { status: 400 });
    const { entryId, ...rest } = parsed.data;

    const entry = await prisma.pipelineEntry.findUnique({ where: { id: entryId } });
    if (!entry || entry.userId !== user.id || entry.pipelineId !== id) {
      return NextResponse.json({ error: "Entry not found" }, { status: 404 });
    }

    // The move and its deal event commit together (Admetos ADR 0060).
    const updated = await withEvents(
      (tx) => {
        const now = new Date();
        return tx.pipelineEntry.update({ where: { id: entryId }, data: { ...rest, ...closedAtFor(entry.stage, rest.stage, now), lastActivityAt: now } });
      },
      async (tx, moved, cfg) => {
        if (rest.stage) await queueDealEvent(tx, cfg, moved.id, entry.stage);
      },
      prisma,
    );
    return NextResponse.json({ entry: updated });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    console.error("PATCH pipeline entries", e);
    return NextResponse.json({ error: "Failed to update entry" }, { status: 500 });
  }
}
