import { OpError } from "@/lib/op-error";
import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { setAutopilot } from "@/lib/outreach/outbox-operations";

const schema = z.object({ on: z.boolean(), confirm: z.string().max(40).optional() });

// POST /api/outreach/settings/autopilot { on: true, confirm: "autopilot" } | { on: false }
// Turning off pulls every unsent autopilot-approved email back to waiting.
export async function POST(req: Request) {
  return humanRoute("POST /api/outreach/settings/autopilot", "autopilot", 10, async ({ userId, admin }) => {
    const input = await parseBody(req, schema);
    if (input.on && !admin) throw new OpError("Only a workspace admin can start autopilot.", 403);
    return setAutopilot(userId, input);
  });
}
