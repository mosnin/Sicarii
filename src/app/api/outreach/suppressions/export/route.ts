import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";
import { exportSuppressionsCsv } from "@/lib/outreach/suppression-operations";

// GET /api/outreach/suppressions/export -> text/csv (kind,value,reason,rule,created_at), active rows only.
export async function GET() {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`outreach-suppressions-export:${user.id}`, 10, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const csv = await exportSuppressionsCsv(user.id);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="never-email-list.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("GET /api/outreach/suppressions/export", e);
    return NextResponse.json({ error: "Request failed" }, { status: 500 });
  }
}
