import { getDbUser } from "@/lib/server-user";
import { campaignStats, listCampaigns } from "@/lib/outreach/campaign-operations";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { listSegments } from "@/lib/field-operations";
import { FloatIn } from "@/components/ui/float-in";
import { CampaignsList, type CampaignListItem } from "@/components/outreach/campaigns-list";

export const dynamic = "force-dynamic";

// Server component: campaigns, each with its stats, through the ops layer.
export default async function CampaignsPage({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const { archived } = await searchParams;
  const showArchived = archived === "1";
  const user = await getDbUser();
  if (!user) {
    return <p className="text-sm text-fg-tertiary">Your account is being set up. Refresh in a moment.</p>;
  }

  const [campaigns, segments, settings] = await Promise.all([
    listCampaigns(user.id, { includeArchived: showArchived }),
    listSegments(user.id),
    getOutreachSettings(user.id),
  ]);
  const stats = await Promise.all(campaigns.map((c) => campaignStats(user.id, c.id)));
  const items: CampaignListItem[] = campaigns.map((c, i) => ({
    id: c.id,
    name: c.name,
    status: c.status,
    sequenceLength: c.sequenceLength,
    updatedAt: c.updatedAt.toISOString(),
    stats: stats[i],
  }));

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Campaigns</h1>
      <FloatIn>
        <CampaignsList
          campaigns={items}
          showArchived={showArchived}
          segments={segments.map((s) => ({ id: s.id, name: s.name, members: s._count.members }))}
          defaults={{ sequenceLength: Math.min(settings.sequenceLength, 6), followUpDays: settings.followUpDays }}
        />
      </FloatIn>
    </div>
  );
}
