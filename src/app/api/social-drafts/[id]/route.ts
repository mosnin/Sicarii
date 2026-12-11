import { z } from "zod";
import { humanRoute, body } from "@/lib/channels/route";
import { discardSocialDraft, markSocialPosted, updateSocialDraft } from "@/lib/channels/social";

const patchSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("edit"), body: z.string().min(1).max(70000) }),
  z.object({ action: z.literal("posted"), url: z.string().trim().max(2000).optional() }),
  z.object({ action: z.literal("discard") }),
]);

// PATCH /api/social-drafts/[id] - { action: edit, body } | { action: posted, url? } | { action: discard }.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return humanRoute("PATCH /api/social-drafts/[id]", { bucket: "social-write", limit: 30 }, async (user) => {
    const { id } = await params;
    const b = await body(req, patchSchema);
    if (b.action === "edit") return { draft: await updateSocialDraft(user.id, id, b) };
    if (b.action === "posted") return { draft: await markSocialPosted(user.id, id, b) };
    return { draft: await discardSocialDraft(user.id, id) };
  });
}
