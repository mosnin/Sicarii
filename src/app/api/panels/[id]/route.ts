import { NextRequest, NextResponse } from "next/server";

import { getAuthenticatedUser } from "@/lib/auth-utils";
import { OpError } from "@/lib/op-error";
import { deletePanel } from "@/lib/panels/operations";

// DELETE /api/panels/[id] - remove a saved panel from the workspace.
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthenticatedUser();
    const { id } = await params;
    return NextResponse.json(await deletePanel(user.id, id));
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("DELETE /api/panels/[id]", e);
    return NextResponse.json({ error: "Failed to remove panel" }, { status: 500 });
  }
}
