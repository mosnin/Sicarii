import { NextRequest } from "next/server";
import { humanRoute } from "@/lib/outreach/send-routes";
import { listOutbox } from "@/lib/outreach/outbox-operations";
import { OpError } from "@/lib/op-error";
import type { OutboundStatus } from "@/generated/prisma/client";

const STATUSES: OutboundStatus[] = ["PENDING_APPROVAL", "APPROVED", "HELD", "SENDING", "SENT", "MAYBE_SENT", "FAILED", "CANCELLED", "REJECTED"];

// GET /api/outreach/outbox?status=PENDING_APPROVAL,HELD&limit=50
export async function GET(req: NextRequest) {
  return humanRoute("GET /api/outreach/outbox", "outbox-read", 120, async ({ userId }) => {
    const raw = req.nextUrl.searchParams.get("status");
    const status = raw ? (raw.split(",").map((s) => s.trim().toUpperCase()) as OutboundStatus[]) : undefined;
    if (status?.some((s) => !STATUSES.includes(s))) throw new OpError(`status must be one of ${STATUSES.join(", ")}`, 400);
    const limit = Number(req.nextUrl.searchParams.get("limit") ?? "") || undefined;
    return { emails: await listOutbox(userId, { status, limit }) };
  });
}
