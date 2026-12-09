import { humanRoute } from "@/lib/channels/route";
import { approveAndSendText } from "@/lib/channels/texting";

// POST /api/texting/messages/[id]/send - a person approves and sends a draft
// through the workspace's Twilio. Human session only; never an MCP tool. The
// full consent gate (consent, never-contact list, quiet hours) runs again.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return humanRoute("POST /api/texting/messages/[id]/send", { bucket: "texting-send", limit: 20 }, async (user) => ({
    text: await approveAndSendText(user.id, (await params).id),
  }));
}
