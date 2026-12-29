import { NextRequest } from "next/server";
import { z } from "zod";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { verifyEmail } from "@/lib/prospecting/email-status";

const schema = z.object({ contactId: z.string().min(1).max(100) });

// POST /api/prospecting/verify {contactId} - check a contact's email (or its
// stored guess) with Bouncer. Credits are charged only on a definite answer.
export async function POST(req: NextRequest) {
  return prospectingRoute("POST /api/prospecting/verify", "verify", 30, async (userId) => {
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error.flatten());
    return verifyEmail(userId, parsed.data.contactId);
  });
}
