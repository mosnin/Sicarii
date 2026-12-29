import { z } from "zod";
import { humanRoute, body } from "@/lib/channels/route";
import { deleteMeeting, updateMeeting } from "@/lib/channels/meetings";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  startsAt: z.string().min(1).optional(),
  endsAt: z.string().nullable().optional(),
  notes: z.string().max(10000).nullable().optional(),
});

// PATCH /api/meetings/[id] - reschedule or edit.
export async function PATCH(req: Request, { params }: Ctx) {
  return humanRoute("PATCH /api/meetings/[id]", { bucket: "meetings-write", limit: 30 }, async (user) => ({
    meeting: await updateMeeting(user.id, (await params).id, await body(req, patchSchema)),
  }));
}

// DELETE /api/meetings/[id]
export async function DELETE(_req: Request, { params }: Ctx) {
  return humanRoute("DELETE /api/meetings/[id]", { bucket: "meetings-write", limit: 30 }, async (user) => deleteMeeting(user.id, (await params).id));
}
