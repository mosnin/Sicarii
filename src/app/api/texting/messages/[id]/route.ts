import { z } from "zod";
import { humanRoute, body } from "@/lib/channels/route";
import { discardTextDraft, updateTextDraft } from "@/lib/channels/texting";

type Ctx = { params: Promise<{ id: string }> };

// PATCH /api/texting/messages/[id] - edit a draft's body.
export async function PATCH(req: Request, { params }: Ctx) {
  return humanRoute("PATCH /api/texting/messages/[id]", { bucket: "texting-draft", limit: 30 }, async (user) => ({
    text: await updateTextDraft(user.id, (await params).id, await body(req, z.object({ body: z.string().min(1).max(1600) }))),
  }));
}

// DELETE /api/texting/messages/[id] - discard a draft.
export async function DELETE(_req: Request, { params }: Ctx) {
  return humanRoute("DELETE /api/texting/messages/[id]", { bucket: "texting-draft", limit: 30 }, async (user) => discardTextDraft(user.id, (await params).id));
}
