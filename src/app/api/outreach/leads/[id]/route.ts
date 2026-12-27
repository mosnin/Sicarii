import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";
import { updateLeadStatus } from "@/lib/outreach/form-leads";

const patchSchema = z.object({ status: z.enum(["new", "answered", "dismissed"]) });

// PATCH /api/outreach/leads/[id] { status: "new" | "answered" | "dismissed" } -> { lead }
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthenticatedUser();
    const { id } = await params;
    const rate = await checkRateLimit(`outreach-leads-edit:${user.id}`, 60, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "status must be new, answered or dismissed" }, { status: 400 });
    return NextResponse.json({ lead: await updateLeadStatus(user.id, id, parsed.data.status) });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("PATCH /api/outreach/leads/[id]", "request failed");
    return NextResponse.json({ error: "Request failed" }, { status: 500 });
  }
}
