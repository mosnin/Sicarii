import { z } from "zod";
import { humanRoute, body } from "@/lib/channels/route";
import { deleteTwilioCredentials, getTwilioStatus, setTwilioCredentials } from "@/lib/channels/texting";

// GET /api/texting/settings - { configured, accountSid (masked), fromNumber, webhookUrl }.
// The webhookUrl is what the person pastes into the Twilio number's
// "A message comes in" webhook (HTTP POST).
export async function GET() {
  return humanRoute("GET /api/texting/settings", { bucket: "texting-read", limit: 120, admin: true }, async (user) => getTwilioStatus(user.id));
}

const putSchema = z.object({
  accountSid: z.string().trim().min(1).max(64),
  authToken: z.string().trim().min(1).max(64),
  fromNumber: z.string().trim().min(1).max(32),
});

// PUT /api/texting/settings - connect (or replace) the workspace's own Twilio account.
export async function PUT(req: Request) {
  return humanRoute("PUT /api/texting/settings", { bucket: "texting-settings", limit: 10, admin: true }, async (user) =>
    setTwilioCredentials(user.id, await body(req, putSchema)),
  );
}

// DELETE /api/texting/settings - disconnect Twilio (texts and consent records stay).
export async function DELETE() {
  return humanRoute("DELETE /api/texting/settings", { bucket: "texting-settings", limit: 10, admin: true }, async (user) => deleteTwilioCredentials(user.id));
}
