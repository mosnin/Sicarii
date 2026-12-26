import { NextRequest, NextResponse } from "next/server";
import { getWorkspaceAdmin } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { approveAutopilotPlan } from "@/lib/autopilot-operations";
import { OpError } from "@/lib/crm-operations";

// POST /api/autopilot-plans/[id]/approve - flip a draft/paused/exhausted plan
// to active and open its first budget window.
//
// Resolve only a signed-in Admetos admin. The plan records the person.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { account:user,actor } = await getWorkspaceAdmin();
    const { id } = await params;

    const rate = await checkRateLimit(`autopilot-approve:${user.id}`, 20, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });

    const label = [actor.firstName, actor.lastName].filter(Boolean).join(" ").trim() || actor.email;
    const plan = await approveAutopilotPlan(user.id, id, { id: actor.id, label });
    return NextResponse.json({ plan });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("POST /api/autopilot-plans/[id]/approve", e);
    return NextResponse.json({ error: "Failed to approve plan" }, { status: 500 });
  }
}
