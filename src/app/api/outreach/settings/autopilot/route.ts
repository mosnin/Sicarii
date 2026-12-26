import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { setAutopilot } from "@/lib/outreach/outbox-operations";

const schema = z.object({ on: z.boolean(), confirm: z.string().max(40).optional() });

// POST /api/outreach/settings/autopilot { on: true, confirm: "autopilot" } | { on: false }
// Turning off pulls every unsent autopilot-approved email back to waiting.
export async function POST(req: Request) {
  return humanRoute("POST /api/outreach/settings/autopilot", "autopilot", 10, async ({ userId }) => {
    const input = await parseBody(req, schema);
    return setAutopilot(userId, input);
  });
}
