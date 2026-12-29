import { workspaceMarker } from "@/lib/admetos/scope";
import { z } from "zod";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { availableWorkspaces } from "@/lib/admetos/workspaces";
import { checkRateLimit, refusal } from "@/lib/rate-limit";

const query = z.object({ q: z.string().trim().max(80).default(""), cursor: z.string().uuid().optional() });
const headers = { "Cache-Control": "private, no-store" };
export async function GET(req: Request) {
  const active = await getAuthContextOrNull();
  if (!active) return new Response(null, { status: 401, headers });
  const marker = req.headers.get("x-scalar-view");
  if (marker && marker !== workspaceMarker(active.account.id, active.actor.id))
    return new Response(null, { status: 403, headers });
  const parsed = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return new Response(null, { status: 400, headers });
  const limit = await checkRateLimit("workspace-picker:" + active.actor.id, 60, 60000);
  if (!limit.success) return refusal(limit, { message: "Too many workspace searches." });
  const list = await availableWorkspaces(
    active.actor.id,
    active.account.id,
    parsed.data.q,
    parsed.data.cursor,
  );
  return Response.json(list, { headers });
}
