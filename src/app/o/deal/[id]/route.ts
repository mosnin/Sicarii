import { NextRequest, NextResponse } from "next/server";

import { getDbUser } from "@/lib/server-user";
import { prisma } from "@/lib/prisma";

// GET /o/deal/<id> - the URL the Admetos manifest declares for a deal.
//
// A deal (a pipeline entry) has no page of its own; it is read on its
// contact's page. This resolves the id to that page for the account that owns
// it. Anyone else, and a deal that does not exist, gets the same 404, so the
// URL never says whether an id exists. Signed-out visitors are sent to sign-in
// by the proxy before this runs.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getDbUser();
  if (!user) return new NextResponse(null, { status: 404 });
  const entry = await prisma.pipelineEntry.findUnique({
    where: { id },
    select: { userId: true, contactId: true },
  });
  if (!entry || entry.userId !== user.id) return new NextResponse(null, { status: 404 });
  return NextResponse.redirect(new URL(`/crm/${encodeURIComponent(entry.contactId)}`, req.url));
}
