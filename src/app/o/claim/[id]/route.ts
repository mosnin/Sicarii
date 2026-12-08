import { NextRequest, NextResponse } from "next/server";

import { getDbUser } from "@/lib/server-user";
import { prisma } from "@/lib/prisma";

// GET /o/claim/<id> - the URL the Admetos manifest declares for a claim.
//
// Scalar's claims are corrections (ADR 0056): `correction.override.<kind>.<id>`,
// a person fixing what an agent enriched on a contact or company. The claim is
// read on that record's page, so this resolves to it for the account that
// owns it. Anyone else, and an id that names nothing, gets the same 404.
const CLAIM = /^correction\.override\.(contact|company)\.([A-Za-z0-9-]{1,64})$/;

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const m = CLAIM.exec(id);
  const user = await getDbUser();
  if (!m || !user) return new NextResponse(null, { status: 404 });
  const [, kind, recordId] = m;
  const row =
    kind === "contact"
      ? await prisma.contact.findUnique({ where: { id: recordId }, select: { userId: true } })
      : await prisma.entity.findUnique({ where: { id: recordId }, select: { userId: true } });
  if (!row || row.userId !== user.id) return new NextResponse(null, { status: 404 });
  const path = kind === "contact" ? `/crm/${encodeURIComponent(recordId!)}` : `/crm/entity/${encodeURIComponent(recordId!)}`;
  return NextResponse.redirect(new URL(path, req.url));
}
