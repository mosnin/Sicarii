import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";
import { explainSuppression } from "@/lib/outreach/suppression-operations";

// GET /api/outreach/suppressions/[id]/why
// Returns { id, kind, value, reason, rule, matched, createdAt, undoneAt,
//           source: { id, fromAddr, subject, receivedAt, excerpt } | null }.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthenticatedUser();
    const { id } = await params;
    const rate = await checkRateLimit(`outreach-suppression-why:${user.id}`, 120, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    return NextResponse.json(await explainSuppression(user.id, id));
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("GET /api/outreach/suppressions/[id]/why", e);
    return NextResponse.json({ error: "Request failed" }, { status: 500 });
  }
}
