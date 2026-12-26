import { getAuthContextOrNull } from "@/lib/auth-utils";

export async function GET() {
  const active = await getAuthContextOrNull();
  return new Response(null, {status: active ? 204 : 401, headers: {"Cache-Control":"private, no-store"}});
}
