import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { getOutreachSettings, updateOutreachSettings } from "@/lib/outreach/settings";

const schema = z.object({ action: z.enum(["pause", "resume"]), reason: z.string().trim().max(300).optional() });

// GET /api/outreach/sending - { paused, reason, pausedAt, autopilot }
export async function GET() {
  return humanRoute("GET /api/outreach/sending", "sending-read", 60, async ({ userId }) => {
    const s = await getOutreachSettings(userId);
    return { paused: s.sendingPaused, reason: s.sendingPausedReason, pausedAt: s.sendingPausedAt, autopilot: s.autopilot };
  });
}

// POST /api/outreach/sending { action: "pause" | "resume", reason? } - the one switch for all sending.
export async function POST(req: Request) {
  return humanRoute("POST /api/outreach/sending", "sending-switch", 20, async ({ userId }) => {
    const { action, reason } = await parseBody(req, schema);
    const s =
      action === "pause"
        ? await updateOutreachSettings(userId, { sendingPaused: true, sendingPausedAt: new Date(), sendingPausedReason: reason || "Paused by you" })
        : await updateOutreachSettings(userId, { sendingPaused: false, sendingPausedAt: null, sendingPausedReason: null });
    return { paused: s.sendingPaused, reason: s.sendingPausedReason, pausedAt: s.sendingPausedAt };
  });
}
