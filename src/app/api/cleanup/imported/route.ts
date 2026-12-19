import { NextRequest, NextResponse } from "next/server";
import { busConfig } from "@/lib/admetos/bus";
import { removeWithDeals } from "@/lib/admetos/outbox";
import { prisma } from "@/lib/prisma";
import { getAuthContext } from "@/lib/auth-utils";

// The only source this cleanup removes: the records the Synthoz firehose bug
// misattributed. It deletes in bulk from the signed-in account, which in a team
// is the shared workspace CRM, so it never takes a list of tags from the caller
// (naming "discovery" or "manual" would empty the CRM).
const SOURCES = ["synthoz-webhook"];

// POST /api/cleanup/imported  body: {} (a `sources` list naming anything but
// synthoz-webhook is refused). In a team workspace only an admin may run it.
export async function POST(req: NextRequest) {
  try {
    const ctx = await getAuthContext();
    if (ctx.workspaceRole === "member") {
      return NextResponse.json({ error: "Only a team admin can clean up imported records." }, { status: 403 });
    }
    const body = (await req.json().catch(() => null)) as { sources?: unknown } | null;
    const asked = body?.sources;
    if (asked !== undefined && (!Array.isArray(asked) || asked.some((s) => !SOURCES.includes(s as string)))) {
      return NextResponse.json({ error: "Only records imported by the Synthoz webhook can be cleaned up." }, { status: 400 });
    }

    const where = { userId: ctx.account.id, source: { in: SOURCES } };
    const [contacts, entities] = busConfig()
      ? await removeWithDeals(prisma, ctx.account.id, { contact: where }, async tx => [
          await tx.contact.deleteMany({ where }), await tx.entity.deleteMany({ where }),
        ])
      : await prisma.$transaction([prisma.contact.deleteMany({ where }), prisma.entity.deleteMany({ where })]);

    return NextResponse.json({
      ok: true,
      sources: SOURCES,
      deletedContacts: contacts.count,
      deletedEntities: entities.count,
    });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    console.error("POST /api/cleanup/imported", e);
    return NextResponse.json({ error: "Cleanup failed" }, { status: 500 });
  }
}
