"use client";

/**
 * CampaignsList: every campaign with its numbers in one record table, and
 * the "New campaign" dialog. Rows open the campaign's page.
 */

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Add, Send } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { CAMPAIGN_STATUS, STAT_LABELS, type CampaignStatsView } from "@/components/outreach/campaigns-format";
import { CampaignsCreateDialog, type SegmentOption } from "@/components/outreach/campaigns-create-dialog";

export type CampaignListItem = {
  id: string;
  name: string;
  status: string;
  sequenceLength: number;
  updatedAt: string;
  stats: CampaignStatsView;
};

export function CampaignsList({
  campaigns,
  showArchived,
  segments,
  defaults,
}: {
  campaigns: CampaignListItem[];
  showArchived: boolean;
  segments: SegmentOption[];
  defaults: { sequenceLength: number; followUpDays: number[] };
}) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-fg-secondary">
        {campaigns.length ? `${campaigns.length} campaign${campaigns.length === 1 ? "" : "s"}` : ""}
      </p>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" asChild>
          <Link href={showArchived ? "/campaigns" : "/campaigns?archived=1"}>{showArchived ? "Hide archived" : "Show archived"}</Link>
        </Button>
        <Button size="sm" onClick={() => setCreating(true)}>
          <Add className="size-4" /> New campaign
        </Button>
      </div>
    </div>
  );

  return (
    <div className="space-y-3">
      {header}
      {campaigns.length === 0 ? (
        <div className="rounded-[8px] border border-dashed border-border">
          <EmptyState
            icon={Send}
            title="No campaigns yet"
            description="A campaign is a short sequence Scalar writes for the people you pick. Every email waits in the Outbox for you unless autopilot is on."
            action={
              <Button size="sm" onClick={() => setCreating(true)}>
                <Add className="size-4" /> New campaign
              </Button>
            }
          />
        </div>
      ) : (
        <div className="overflow-x-auto rounded-[8px] border border-border">
          <table className="twenty-table">
            <thead>
              <tr>
                <th scope="col">Campaign</th>
                <th scope="col">Status</th>
                {STAT_LABELS.map((s) => (
                  <th key={s.key} scope="col" className="text-right">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => {
                const status = CAMPAIGN_STATUS[c.status] ?? { label: c.status, variant: "outline" as const };
                return (
                  <tr key={c.id} className="cursor-pointer" onClick={() => router.push(`/campaigns/${c.id}`)}>
                    <td className="max-w-64">
                      <Link href={`/campaigns/${c.id}`} className="block truncate font-medium text-foreground hover:underline" onClick={(e) => e.stopPropagation()}>
                        {c.name}
                      </Link>
                    </td>
                    <td>
                      <Badge variant={status.variant}>{status.label}</Badge>
                    </td>
                    {STAT_LABELS.map((s) => (
                      <td key={s.key} className="text-right tabular-nums text-fg-secondary">
                        {c.stats[s.key] ? c.stats[s.key].toLocaleString("en-US") : <span className="text-fg-light">0</span>}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {creating && <CampaignsCreateDialog open={creating} onOpenChange={setCreating} segments={segments} defaults={defaults} />}
    </div>
  );
}
