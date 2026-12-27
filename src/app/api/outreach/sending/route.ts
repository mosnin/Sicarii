import {requireSameView} from "@/lib/admetos/scope";
import {announceMail} from "@/lib/sales/live";
import { OpError } from "@/lib/op-error";
import { z } from "zod";
import { humanRoute,mailRoute, parseBody } from "@/lib/outreach/send-routes";
import { getOutreachSettings, updateOutreachSettings, changeWorkspaceSettings } from "@/lib/outreach/settings";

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
  return mailRoute(req,"switch","POST /api/outreach/sending", "sending-switch", 20, async ({ userId, admin,actorId },auth) => {
    requireSameView(req,userId,actorId);
    const { action, reason } = await parseBody(req, schema);
    if (action === "resume" && !admin) throw new OpError("Only a workspace admin can resume sending.", 403);
    const s =
      action === "pause"
        ? await updateOutreachSettings(userId, { sendingPaused: true, sendingPausedAt: new Date(), sendingPausedReason: reason || "Paused by you" })
        : await changeWorkspaceSettings(auth, { sendingPaused: false, sendingPausedAt: null, sendingPausedReason: null });
    await announceMail(userId);
    return { paused: s.sendingPaused, reason: s.sendingPausedReason, pausedAt: s.sendingPausedAt };
  });
}
