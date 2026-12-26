import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";
import { CONVERSATION_ACTIONS, getConversation, setConversationState } from "@/lib/outreach/conversation-operations";

function errorResponse(e: unknown, where: string) {
  if (e instanceof NextResponse) return e;
  if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error(where, e);
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}

// GET /api/outreach/conversations/[contactId]
// Human session. Returns { contact, state, needsHuman, items: ThreadItem[] } (oldest first).
export async function GET(_req: NextRequest, { params }: { params: Promise<{ contactId: string }> }) {
  try {
    const user = await getAuthenticatedUser();
    const { contactId } = await params;
    const rate = await checkRateLimit(`outreach-conversation:${user.id}`, 120, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    return NextResponse.json(await getConversation(user.id, contactId));
  } catch (e) {
    return errorResponse(e, "GET /api/outreach/conversations/[contactId]");
  }
}

const actionSchema = z.object({ action: z.enum(CONVERSATION_ACTIONS) });

// POST /api/outreach/conversations/[contactId] { action: "hand_back" | "close" | "reopen" }
// Human only (never an MCP tool). Returns { contactId, state }.
export async function POST(req: NextRequest, { params }: { params: Promise<{ contactId: string }> }) {
  try {
    const user = await getAuthenticatedUser();
    const { contactId } = await params;
    const rate = await checkRateLimit(`outreach-conversation-action:${user.id}`, 60, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const parsed = actionSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "action must be hand_back, close or reopen" }, { status: 400 });
    return NextResponse.json(await setConversationState(user.id, contactId, parsed.data.action));
  } catch (e) {
    return errorResponse(e, "POST /api/outreach/conversations/[contactId]");
  }
}
