"use client";

/**
 * CampaignsDetail: one campaign's header (status and the human decisions:
 * Activate or Resume, Pause, Archive), its numbers, and the brief and steps
 * as an editable panel. Activate is a human action behind a signed-in
 * session; every change ends in router.refresh().
 */

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Edit, Pause, Send, SpinnerArc } from "@/components/jiggicons";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, plural } from "@/components/outreach/outbox-format";
import { CAMPAIGN_STATUS, STAT_LABELS, type CampaignStatsView } from "@/components/outreach/campaigns-format";
import {
  SELECT_CLASS,
  StepsFields,
  padDays,
  type SegmentOption,
} from "@/components/outreach/campaigns-create-dialog";

export type CampaignDetailData = {
  id: string;
  revision: number;
  name: string;
  status: string;
  brief: string | null;
  sequenceLength: number;
  followUpDays: number[];
  segmentId: string | null;
  stats: CampaignStatsView;
};

export function CampaignsDetail({
  campaign,
  segments,
}: {
  campaign: CampaignDetailData;
  segments: SegmentOption[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [editing, setEditing] = useState(false);

  const status = CAMPAIGN_STATUS[campaign.status] ?? { label: campaign.status, variant: "outline" as const };
  const archived = campaign.status === "ARCHIVED";
  const segment = segments.find((s) => s.id === campaign.segmentId);

  async function setStatus(next: "ACTIVE" | "PAUSED" | "ARCHIVED") {
    setBusy(next);
    setError(null);
    setNotice(null);
    const r =
      next === "ARCHIVED"
        ? await api(`/api/outreach/campaigns/${campaign.id}?expectedRevision=${campaign.revision}`, {
            method: "DELETE",
          })
        : await api(`/api/outreach/campaigns/${campaign.id}`, {
            method: "PATCH",
            body: { status: next, expectedRevision: campaign.revision },
          });
    setBusy(null);
    if (!r.ok) return setError(r.error ?? "That didn't work. Try again.");
    setArchiveOpen(false);
    setNotice(
      next === "ACTIVE"
        ? "Active. Monitor drafts and delivery decisions in the Outbox."
        : next === "PAUSED"
          ? "Paused. Nothing new is written until you resume."
          : "Archived. Sequences stopped and open drafts cancelled. Delivery history is preserved.",
    );
    router.refresh();
  }

  const spinner = <SpinnerArc animate="none" className="size-4 animate-spin" />;

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-full">
          <Link
            href="/campaigns"
            className="inline-flex items-center gap-1 text-xs text-fg-tertiary hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" /> Campaigns
          </Link>
          <div className="mt-1 flex min-w-0 items-center gap-2">
            <h2 className="truncate text-xl font-semibold text-foreground">{campaign.name}</h2>
            <Badge variant={status.variant}>{status.label}</Badge>
            <Link
              href={"/numbers?view=outcomes&campaign=" + encodeURIComponent(campaign.id)}
              className="shrink-0 text-xs text-fg-secondary underline underline-offset-2"
            >
              Outcomes
            </Link>
          </div>
          <p className="mt-0.5 wrap-anywhere text-sm text-fg-tertiary">
            {plural(campaign.sequenceLength, "email")}
            {campaign.sequenceLength > 1 &&
              `, follow-ups after ${padDays(campaign.followUpDays, campaign.sequenceLength).join(", ")} days`}
            {segment ? ` · segment ${segment.name}` : ""}
          </p>
        </div>
        {!archived && (
          <div className="flex flex-wrap items-center gap-1.5">
            {campaign.status === "ACTIVE" ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void setStatus("PAUSED")}
                disabled={busy !== null}
              >
                {busy === "PAUSED" ? spinner : <Pause className="size-4" />}
                Pause
              </Button>
            ) : (
              <Button size="sm" onClick={() => void setStatus("ACTIVE")} disabled={busy !== null}>
                {busy === "ACTIVE" ? spinner : <Send className="size-4" />}
                {campaign.status === "PAUSED" ? "Resume" : "Activate"}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setArchiveOpen(true)} disabled={busy !== null}>
              Archive
            </Button>
          </div>
        )}
      </div>

      {campaign.status === "DRAFT" && (
        <p className="text-sm text-fg-secondary">
          Activation starts drafting for enrolled contacts. Autopilot can send eligible drafts.
        </p>
      )}
      {(error || notice) && (
        <p role="status" className={error ? "text-sm text-destructive" : "text-sm text-fg-secondary"}>
          {error ?? notice}
        </p>
      )}

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-4 lg:grid-cols-7">
        {STAT_LABELS.map((s) => (
          <div
            key={s.key}
            className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-1 bg-card px-2.5 py-2 last:max-lg:col-span-2 sm:block sm:px-3 sm:py-2.5"
          >
            <dt className="twenty-label">
              {s.key === "waitingApproval" ? (
                <>
                  <span className="sm:hidden">Waiting</span>
                  <span className="hidden sm:inline">{s.label}</span>
                </>
              ) : (
                s.label
              )}
            </dt>
            <dd className="text-sm font-medium tabular-nums text-foreground sm:mt-0.5 sm:text-xl sm:font-semibold">
              {campaign.stats[s.key].toLocaleString("en-US")}
            </dd>
          </div>
        ))}
      </dl>

      <section className="rounded-2xl border border-border bg-card">
        <header className="flex h-10 items-center justify-between border-b border-border px-3">
          <h2 className="text-sm font-medium text-foreground">Brief and steps</h2>
          {!editing && !archived && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              <Edit className="size-4" /> Edit
            </Button>
          )}
        </header>
        {editing ? (
          <EditForm
            campaign={campaign}
            segments={segments}
            onDone={(saved) => {
              setEditing(false);
              if (saved) {
                setNotice("Saved. New emails follow the updated brief and steps.");
                router.refresh();
              }
            }}
          />
        ) : (
          <div className="p-3">
            {campaign.brief ? (
              <p className="whitespace-pre-wrap wrap-anywhere text-sm text-foreground">{campaign.brief}</p>
            ) : (
              <p className="text-sm text-fg-tertiary">
                No brief yet. Scalar writes from your offer and what it knows about each person; a brief
                sharpens the angle.
              </p>
            )}
          </div>
        )}
      </section>

      <Dialog open={archiveOpen} onOpenChange={(d) => setArchiveOpen(d.open)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Archive this campaign?</DialogTitle>
            <DialogDescription>
              Every sequence in it stops and unsent drafts are cancelled. The history stays. An archived
              campaign can&apos;t be reactivated.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => setArchiveOpen(false)}>
              Keep it
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => void setStatus("ARCHIVED")}
              disabled={busy !== null}
            >
              {busy === "ARCHIVED" && spinner}
              Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EditForm({
  campaign,
  segments,
  onDone,
}: {
  campaign: CampaignDetailData;
  segments: SegmentOption[];
  onDone: (saved: boolean) => void;
}) {
  const [name, setName] = useState(campaign.name);
  const [brief, setBrief] = useState(campaign.brief ?? "");
  const [length, setLength] = useState(Math.min(6, campaign.sequenceLength));
  const [days, setDays] = useState(padDays(campaign.followUpDays, campaign.sequenceLength));
  const [segmentId, setSegmentId] = useState(campaign.segmentId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const r = await api(`/api/outreach/campaigns/${campaign.id}`, {
      method: "PATCH",
      body: {
        expectedRevision: campaign.revision,
        name: name.trim(),
        brief: brief.trim() || null,
        sequenceLength: length,
        followUpDays: padDays(days, length),
        segmentId: segmentId || null,
      },
    });
    setBusy(false);
    if (!r.ok) return setError(r.error ?? "Couldn't save.");
    onDone(true);
  }

  return (
    <form
      className="space-y-3 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && !busy) void save();
      }}
    >
      <label className="block">
        <span className="twenty-label">Name</span>
        <Input
          className="mt-1"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={200}
          disabled={busy}
        />
      </label>
      <div>
        <label className="twenty-label" htmlFor="campaign-brief">
          Brief for the writer
        </label>
        <Textarea
          id="campaign-brief"
          className="mt-1"
          rows={6}
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          maxLength={10000}
          disabled={busy}
        />
      </div>
      <StepsFields
        length={length}
        days={days}
        onChange={(l, d) => {
          setLength(l);
          setDays(d);
        }}
        disabled={busy}
      />
      <label className="block">
        <span className="twenty-label">Segment</span>
        <select
          className={cn(SELECT_CLASS, "mt-1 block w-full")}
          value={segmentId}
          onChange={(e) => setSegmentId(e.target.value)}
          disabled={busy}
        >
          <option value="">No segment</option>
          {segments.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.members})
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs text-fg-secondary">
        Changing the brief, segment or timing holds open drafts for a new review.
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => onDone(false)} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" size="sm" variant="outline" disabled={busy || !name.trim()}>
          {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
          Save
        </Button>
      </div>
    </form>
  );
}
