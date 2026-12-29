import { getAuthContextOrNull } from "@/lib/auth-utils";
import { workspaceMarker } from "@/lib/admetos/scope";
import { WorkspaceAnalytics } from "./workspace";

export const dynamic = "force-dynamic";

export default async function AnalyticsPage() {
  const ctx = await getAuthContextOrNull();
  if (!ctx) return <p>Sign in to Admetos to review this workspace.</p>;
  const marker = workspaceMarker(ctx.account.id, ctx.actor.id);
  return (
    <WorkspaceAnalytics
      key={marker}
      marker={marker}
      stream={!!process.env.SCALAR_LIVE_POSTGRES_URL}
      today={new Date().toISOString().slice(0, 10)}
    />
  );
}
