import { z } from "zod";
import { humanRoute, body } from "@/lib/channels/route";
import { draftMentionReply, mentionToLead, noteMention, skipMention } from "@/lib/channels/mentions";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("to_lead"),
    as: z.enum(["contact", "entity"]).optional(),
    name: z.string().trim().max(200).optional(),
    company: z.string().trim().max(200).optional(),
    domain: z.string().trim().max(200).optional(),
  }),
  z.object({ action: z.literal("reply"), guidance: z.string().max(500).optional() }),
  z.object({ action: z.literal("note") }),
  z.object({ action: z.literal("skip") }),
]);

// POST /api/mentions/[id] - act on a mention: to_lead | reply (draft to copy,
// costs credits, never posted) | note | skip.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return humanRoute("POST /api/mentions/[id]", { bucket: "mentions-act", limit: 30 }, async (user) => {
    const { id } = await params;
    const b = await body(req, actionSchema);
    if (b.action === "to_lead") return mentionToLead(user.id, id, b);
    if (b.action === "reply") return { mention: await draftMentionReply(user.id, id, { guidance: b.guidance }) };
    if (b.action === "note") return { mention: await noteMention(user.id, id) };
    return { mention: await skipMention(user.id, id) };
  });
}
