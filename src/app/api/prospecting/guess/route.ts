import { NextRequest } from "next/server";
import { z } from "zod";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { guessEmail } from "@/lib/prospecting/people";

const schema = z.object({ contactId: z.string().min(1).max(100) });

// POST /api/prospecting/guess {contactId} - guess an address from the
// company's learned format. Stored as a guess, never as the contact's email.
export async function POST(req: NextRequest) {
  return prospectingRoute("POST /api/prospecting/guess", "guess", 60, async (userId) => {
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error.flatten());
    return guessEmail(userId, parsed.data.contactId);
  });
}
