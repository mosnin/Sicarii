import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext, getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";
import { createLead, listLeads, type LeadStatus } from "@/lib/outreach/form-leads";

const STATUSES = ["new", "answered", "dismissed"] as const;

function errorResponse(e: unknown, where: string) {
  if (e instanceof NextResponse) return e;
  if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error(where, "request failed");
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}

// GET /api/outreach/leads?status=new|answered|dismissed&limit=50 -> { leads: InboundLead[] }
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`outreach-leads:${user.id}`, 120, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status");
    const leads = await listLeads(user.id, {
      status: (STATUSES as readonly string[]).includes(status ?? "") ? (status as LeadStatus) : undefined,
      limit: Number(sp.get("limit") ?? 50) || 50,
    });
    return NextResponse.json({ leads });
  } catch (e) {
    return errorResponse(e, "GET /api/outreach/leads");
  }
}

const createSchema = z.object({
  name: z.string().trim().max(200).optional(),
  email: z.string().trim().max(320).optional(),
  phone: z.string().trim().max(50).optional(),
  company: z.string().trim().max(200).optional(),
  message: z.string().trim().max(5000).optional(),
  draft: z.boolean().optional(),
});

// POST /api/outreach/leads { name?, email?, phone?, company?, message?, draft? }
// -> 201 { lead, draftId } (draftId is a MANUAL Outbox row waiting for approval, or null)
export async function POST(req: NextRequest) {
  try {
    const {account:user,actor} = await getAuthContext();
    const rate = await checkRateLimit(`outreach-leads-add:${user.id}`, 30, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const parsed = createSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid lead", details: parsed.error.flatten() }, { status: 400 });
    const result = await createLead(user.id, { ...parsed.data, createdBy: actor.id });
    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    return errorResponse(e, "POST /api/outreach/leads");
  }
}
