import { notFound } from "next/navigation";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { workspaceMarker } from "@/lib/admetos/scope";
import { CampaignReview, CampaignHistory } from "@/components/outreach/campaign-review";
import { campaignHistory, getCampaign, listEnrollments } from "@/lib/outreach/campaign-operations";
import { listSegments } from "@/lib/field-operations";
import { OpError } from "@/lib/op-error";
import { FloatIn } from "@/components/ui/float-in";
import { CampaignsDetail } from "@/components/outreach/campaigns-detail";
import { CampaignsEnrollments, type EnrollmentItem } from "@/components/outreach/campaigns-enrollments";

export const dynamic = "force-dynamic";

async function load(userId: string, id: string) {
  try {
    return await Promise.all([getCampaign(userId, id), listEnrollments(userId, id, { limit: 300 })]);
  } catch (e) {
    if (e instanceof OpError && e.status === 404) return null;
    throw e;
  }
}

// Server component: one campaign, its stats and its people, through the ops layer.
export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getAuthContextOrNull();
  if (!ctx) {
    return <p className="text-sm text-fg-tertiary">Your account is being set up. Refresh in a moment.</p>;
  }
  const { account: user, actor } = ctx;
  const [loaded, segments, changes] = await Promise.all([
    load(user.id, id),
    listSegments(user.id),
    campaignHistory(user.id, id, actor.id),
  ]);
  const marker = workspaceMarker(user.id, actor.id);
  if (!loaded) notFound();
  const [campaign, enrollments] = loaded;
  const segmentOptions = segments.map((s) => ({ id: s.id, name: s.name, members: s._count.members }));
  const segment = segmentOptions.find((s) => s.id === campaign.segmentId) ?? null;

  const items: EnrollmentItem[] = enrollments.map((e) => ({
    id: e.id,
    status: e.status,
    stopReason: e.stopReason,
    nextStep: e.nextStep,
    nextDueAt: e.nextDueAt?.toISOString() ?? null,
    whyPicked: e.whyPicked,
    contact: e.contact,
  }));

  return (
    <div className="space-y-5">
      <h1 className="sr-only">{campaign.name}</h1>
      <FloatIn>
        <CampaignsDetail
          campaign={{
            id: campaign.id,
            revision: campaign.revision,
            name: campaign.name,
            status: campaign.status,
            brief: campaign.brief,
            sequenceLength: campaign.sequenceLength,
            followUpDays: campaign.followUpDays,
            segmentId: campaign.segmentId,
            stats: campaign.stats,
          }}
          segments={segmentOptions}
        />
      </FloatIn>
      {campaign.status !== "ARCHIVED" && (
        <CampaignReview
          key={JSON.stringify([marker, id, campaign.revision])}
          id={id}
          revision={campaign.revision}
          marker={marker}
          stream={!!process.env.SCALAR_LIVE_POSTGRES_URL}
        />
      )}
      <CampaignHistory changes={changes} revision={campaign.revision} />
      <FloatIn delay={0.04}>
        <CampaignsEnrollments
          campaignId={campaign.id}
          archived={campaign.status === "ARCHIVED"}
          sequenceLength={campaign.sequenceLength}
          segment={segment}
          enrollments={items}
          retry={{ noTip: campaign.stats.noTip, writeFailed: campaign.stats.writeFailed }}
        />
      </FloatIn>
    </div>
  );
}
