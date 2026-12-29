import { getAuthContextOrNull } from "@/lib/auth-utils";
import { workspaceMarker } from "@/lib/admetos/scope";

export async function GET() {
  const active = await getAuthContextOrNull();
  return new Response(null, {
    status: active ? 204 : 401,
    headers: {
      "Cache-Control": "private, no-store",
      ...(active ? { "x-scalar-view": workspaceMarker(active.account.id, active.actor.id) } : {}),
    },
  });
}
