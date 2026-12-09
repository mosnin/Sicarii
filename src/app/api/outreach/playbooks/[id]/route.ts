import { NextRequest } from "next/server";
import { humanRoute } from "@/lib/outreach/writing-routes";
import { deleteCustomPlaybook, getPlaybook } from "@/lib/outreach/playbooks";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/outreach/playbooks/[id] - one playbook with its body.
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return humanRoute("GET /api/outreach/playbooks/[id]", "playbooks-read", 120, async (userId) => ({
    playbook: await getPlaybook(userId, id),
  }));
}

// DELETE /api/outreach/playbooks/[id] - delete one of the user's own playbooks (built-ins cannot be deleted).
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return humanRoute("DELETE /api/outreach/playbooks/[id]", "playbooks-write", 30, (userId) => deleteCustomPlaybook(userId, id));
}
