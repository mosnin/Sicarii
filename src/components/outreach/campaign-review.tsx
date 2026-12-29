"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLiveVersion } from "@/components/dashboard/use-live-version";
import { ArrowSync, ChevronLeft, ChevronRight } from "@/components/jiggicons";
import { Button } from "@/components/ui/button";
import type { CopyPage } from "@/lib/outreach/campaign-grounding";
import type { campaignHistory } from "@/lib/outreach/campaign-operations";
import { useReport } from "./outcomes/reads";
import { fmtDateTime, plural } from "./outbox-format";
import { CAMPAIGN_STATUS } from "./campaigns-format";
import { cn } from "@/lib/utils";

type Props = { id: string; revision: number; marker: string; stream: boolean };
const evidence = { matched: "Source matched", needs_proof: "Needs evidence", unflagged: "No claims flagged" };
const state: Record<string, string> = { PENDING_APPROVAL: "Waiting", APPROVED: "Approved", HELD: "Held" };
type Position = { after: string; knowledge: number };

export function CampaignReview({ id, revision, marker, stream }: Props) {
  const router = useRouter();
  const [pages, move] = useState<Position[]>([]);
  const { version, refresh } = useLiveVersion(stream, 7000);
  const last = pages.at(-1);
  const params = new URLSearchParams({ expectedRevision: String(revision) });
  if (last) {
    params.set("after", last.after);
    params.set("expectedKnowledgeRevision", String(last.knowledge));
  }
  const { value, error, busy } = useReport<CopyPage>(
    marker,
    version,
    "/api/outreach/campaigns/" + encodeURIComponent(id) + "/review?" + params.toString(),
  );
  const rows = value?.items ?? [];
  const flagged = rows.filter((item) => item.state === "needs_proof").length;
  return (
    <section className="min-w-0 rounded-2xl border border-border bg-background" aria-busy={busy}>
      <header className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
          <h2 className="text-sm font-medium">Draft review</h2>
          <span className="text-xs text-fg-secondary">
            {value && (
              <>
                {plural(rows.length, "draft")}
                {(last || value.next) && " on this page"}
                {flagged > 0 && <> · {flagged} flagged</>}
              </>
            )}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {(pages.length > 0 || value?.next) && (
            <>
              <Button
                size="sm"
                variant="ghost"
                aria-label="Previous drafts"
                disabled={!last || busy}
                onClick={() => move((p) => p.slice(0, -1))}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span className="text-xs tabular-nums text-fg-secondary">Page {pages.length + 1}</span>
              <Button
                size="sm"
                variant="ghost"
                aria-label="Next drafts"
                disabled={!value?.next || busy}
                onClick={() => {
                  if (value?.next)
                    move((p) => [...p, { after: value.next!, knowledge: value.knowledgeRevision }]);
                }}
              >
                <ChevronRight className="size-4" />
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-label="Refresh draft review"
            disabled={busy}
            onClick={() => {
              move([]);
              refresh();
              router.refresh();
            }}
          >
            <ArrowSync className={cn("size-4", busy && "animate-spin")} animate="none" />
          </Button>
        </div>
      </header>
      {error ? (
        <p role="alert" className="border-t border-border px-3 py-2 text-sm text-tag-red">
          {error}
        </p>
      ) : !value ? (
        <p role="status" className="border-t border-border px-3 py-2 text-sm text-fg-secondary">
          Checking drafts...
        </p>
      ) : !rows.length ? (
        <p className="border-t border-border px-3 py-2 text-sm text-fg-secondary">
          {last
            ? "No more drafts. Return to the previous page."
            : "No open drafts. New messages will appear here before delivery."}
        </p>
      ) : (
        <>
          <ul className="divide-y divide-border border-t border-border">
            {rows.map((row) => (
              <li key={row.id}>
                <Link
                  prefetch={false}
                  href={"/outbox?focus=" + encodeURIComponent(row.id)}
                  className="group grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:grid-cols-[4rem_minmax(0,1fr)_6rem_8rem]"
                >
                  <span className="row-start-2 text-xs text-fg-secondary tabular-nums md:row-start-1">
                    Step {row.step}
                  </span>
                  <span className="col-start-1 row-start-1 truncate text-sm text-foreground group-hover:underline md:col-start-2">
                    {row.subject?.trim() || "Untitled draft"}
                  </span>
                  <span className="col-start-2 row-start-2 text-right text-xs text-fg-secondary md:col-start-3 md:row-start-1">
                    {state[row.status] ?? "Review"}
                  </span>
                  <span
                    className={cn(
                      "col-start-2 row-start-1 text-right text-xs font-medium md:col-start-4",
                      row.state === "needs_proof" ? "text-tag-red" : "text-foreground",
                    )}
                  >
                    {evidence[row.state]}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="border-t border-border px-3 py-2 text-xs text-fg-secondary">
            Open a draft to review the wording, sources and recipient. Check unflagged claims yourself.
          </p>
        </>
      )}
    </section>
  );
}

const names: Record<string, string> = {
  created: "Created",
  status: "Status",
  brief: "Brief",
  name: "Name",
  segmentId: "Segment",
  sequenceLength: "Steps",
  followUpDays: "Timing",
};
export function CampaignHistory({
  changes,
  revision,
}: {
  changes: Awaited<ReturnType<typeof campaignHistory>>;
  revision: number;
}) {
  if (!changes.length) return null;
  return (
    <details className="min-w-0 rounded-2xl border border-border bg-background text-sm">
      <summary className="cursor-pointer px-3 py-2 font-medium">
        Campaign history
        <span className="ml-2 font-normal text-fg-secondary">Revision {revision}</span>
      </summary>
      <ol className="divide-y divide-border border-t border-border">
        {changes.map((item) => (
          <li
            key={item.revision}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium">
                <span className="mr-2 text-xs font-normal text-fg-tertiary">v{item.revision}</span>
                {item.fields.map((v) => names[v] ?? "Updated").join(", ")}
                {item.previous && item.previous !== item.status && (
                  <>
                    {" "}
                    · {CAMPAIGN_STATUS[item.previous].label} to {CAMPAIGN_STATUS[item.status].label}
                  </>
                )}
              </p>
              {(item.cancelled > 0 || item.stopped > 0 || item.held > 0) && (
                <p className="text-xs text-fg-secondary">
                  {[
                    item.cancelled && plural(item.cancelled, "draft") + " cancelled",
                    item.stopped && plural(item.stopped, "sequence") + " stopped",
                    item.held && plural(item.held, "draft") + " held for review",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
            </div>
            <span className="text-xs text-fg-secondary">
              {item.by} ·{" "}
              <time dateTime={item.at} suppressHydrationWarning>
                {fmtDateTime(item.at)}
              </time>
            </span>
          </li>
        ))}
      </ol>
      {changes.length === 10 && (
        <p className="border-t border-border px-3 py-2 text-xs text-fg-secondary">
          Showing the latest ten changes.
        </p>
      )}
    </details>
  );
}
