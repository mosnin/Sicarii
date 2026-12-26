import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";
import { CONVERSATION_FILTERS, listConversations, type ConversationFilter } from "@/lib/outreach/conversation-operations";

// GET /api/outreach/conversations?filter=needs_you|replies|awaiting|all&limit=50
// Human session. Returns { conversations: ConversationRow[] }.
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`outreach-conversations:${user.id}`, 120, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const sp = req.nextUrl.searchParams;
    const filterRaw = sp.get("filter") ?? "needs_you";
    if (!(CONVERSATION_FILTERS as readonly string[]).includes(filterRaw)) {
      return NextResponse.json({ error: "filter must be needs_you, replies, awaiting or all" }, { status: 400 });
    }
    const limit = Number(sp.get("limit") ?? 50);
    const conversations = await listConversations(user.id, { filter: filterRaw as ConversationFilter, limit: Number.isFinite(limit) ? limit : 50 });
    return NextResponse.json({ conversations });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("GET /api/outreach/conversations", e);
    return NextResponse.json({ error: "Failed to load conversations" }, { status: 500 });
  }
}
