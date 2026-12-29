import { getAuthContextOrNull } from "@/lib/auth-utils";
import { workspaceMarker } from "@/lib/admetos/scope";
import { loadSendingSnapshot } from "@/components/outreach/sending-bar-data";
import { ReviewDesk } from "@/components/outreach/review-desk";
import { views } from "@/lib/outreach/review-query";
import { readQueue } from "@/lib/outreach/review-queue";

export const dynamic = "force-dynamic";

export default async function OutboxPage({
  searchParams,
}: {
  searchParams: Promise<{ focus?: string | string[]; view?: string | string[] }>;
}) {
  const [ctx, params] = await Promise.all([getAuthContextOrNull(), searchParams]);
  if (!ctx) return <p className="text-sm text-fg-tertiary">Sign in to Admetos to review this workspace.</p>;
  const userId = ctx.account.id,
    actorId = ctx.actor.id;
  const marker = workspaceMarker(userId, actorId);
  const focus =
    typeof params.focus === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(params.focus)
      ? params.focus
      : undefined;
  const view = focus ? undefined : views.find((v) => v === params.view);
  const [page, snapshot] = await Promise.all([
    readQueue({ userId, actorId }, { focus, view }),
    loadSendingSnapshot(userId),
  ]);
  return (
    <ReviewDesk
      key={JSON.stringify([marker, focus, view])}
      marker={marker}
      focus={focus}
      initial={{ page, snapshot }}
      stream={!!process.env.SCALAR_LIVE_POSTGRES_URL}
      admin={ctx.workspaceRole === "admin"}
    />
  );
}
