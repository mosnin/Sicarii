import { getAuthContext } from "@/lib/auth-utils";
import { workspaceMarker } from "@/lib/admetos/scope";
import { Workbooks } from "./workbooks";

export const dynamic = "force-dynamic";

export default async function WorkbookPage() {
  const { account, actor, workspaceRole } = await getAuthContext();
  const marker = workspaceMarker(account.id, actor.id);
  return (
    <Workbooks
      key={marker}
      session={{ marker, admin: workspaceRole === "admin", stream: !!process.env.SCALAR_LIVE_POSTGRES_URL }}
    />
  );
}
