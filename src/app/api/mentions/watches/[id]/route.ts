import { z } from "zod";
import { humanRoute, body } from "@/lib/channels/route";
import { WATCH_KINDS, checkWatchNow, deleteWatch, updateWatch } from "@/lib/channels/mentions";

type Ctx = { params: Promise<{ id: string }> };

// PATCH /api/mentions/watches/[id] - { active?, kind? }.
export async function PATCH(req: Request, { params }: Ctx) {
  return humanRoute("PATCH /api/mentions/watches/[id]", { bucket: "mentions-write", limit: 30 }, async (user) => ({
    watch: await updateWatch(user.id, (await params).id, await body(req, z.object({ active: z.boolean().optional(), kind: z.enum(WATCH_KINDS).optional() }))),
  }));
}

// POST /api/mentions/watches/[id] - check this watch now.
export async function POST(_req: Request, { params }: Ctx) {
  return humanRoute("POST /api/mentions/watches/[id]", { bucket: "mentions-check", limit: 6 }, async (user) => checkWatchNow(user.id, (await params).id));
}

// DELETE /api/mentions/watches/[id] - stop watching (its mentions go too).
export async function DELETE(_req: Request, { params }: Ctx) {
  return humanRoute("DELETE /api/mentions/watches/[id]", { bucket: "mentions-write", limit: 30 }, async (user) => deleteWatch(user.id, (await params).id));
}
