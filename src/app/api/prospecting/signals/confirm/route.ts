import { NextRequest } from "next/server";
import { z } from "zod";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { confirmSignals } from "@/lib/prospecting/signal-store";

const schema = z.object({ codes: z.union([z.literal("free"), z.array(z.string().trim().min(2).max(40)).max(50)]) });

// POST /api/prospecting/signals/confirm {codes: string[] | "free"} - choose
// which signals Scalar collects. HUMAN SESSION ONLY: there is no MCP tool for
// this, agents can't confirm signals.
export async function POST(req: NextRequest) {
  return prospectingRoute("POST /api/prospecting/signals/confirm", "signals-confirm", 10, async (userId) => {
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error.flatten());
    return confirmSignals(userId, parsed.data.codes);
  });
}
