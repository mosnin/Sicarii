import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { ORB_PALETTE } from "@/components/agent-orb/palette";

// DELETE /api/keys/[id] - revoke a key (soft delete; keeps it auditable).
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthenticatedUser();
    const { id } = await params;
    const key = await prisma.apiKey.findUnique({ where: { id } });
    if (!key || key.userId !== user.id) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    await prisma.apiKey.update({
      where: { id },
      data: { revokedAt: new Date() },
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    console.error("DELETE /api/keys/[id]", e);
    return NextResponse.json({ error: "Failed to revoke key" }, { status: 500 });
  }
}

const patchSchema = z.object({
  orbColor: z
    .string()
    .refine((c) => ORB_PALETTE.some((s) => s.name === c), "Pick a colour from the palette.")
    .nullable(),
});

// PATCH /api/keys/[id] - the colour of the agent's face. Identity only: it
// changes nothing the key may do.
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthenticatedUser();
    const { id } = await params;
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Pick a colour from the palette." }, { status: 400 });
    }
    const key = await prisma.apiKey.findUnique({ where: { id } });
    if (!key || key.userId !== user.id) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    await prisma.apiKey.update({
      where: { id },
      data: { orbColor: parsed.data.orbColor },
    });
    return NextResponse.json({ ok: true, orbColor: parsed.data.orbColor });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    console.error("PATCH /api/keys/[id]", e);
    return NextResponse.json({ error: "Failed to save the colour" }, { status: 500 });
  }
}
