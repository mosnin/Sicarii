import { getAuthContext } from "@/lib/auth-utils";
import { workspaceMarker } from "@/lib/admetos/scope";
import { Views } from "./views";

export const dynamic = "force-dynamic";

export default async function RecordViews() {
  const { account, actor, workspaceRole } = await getAuthContext();
  const marker = workspaceMarker(account.id, actor.id);
  return (
    <Views
      key={marker}
      session={{ marker, admin: workspaceRole === "admin", stream: !!process.env.SCALAR_LIVE_POSTGRES_URL }}
    />
  );
}
