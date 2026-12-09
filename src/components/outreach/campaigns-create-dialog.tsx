"use client";

/**
 * New campaign: name, brief, how many emails, the days between them, and an
 * optional segment to enroll from. Always created as a draft; activating is
 * a separate human decision on the campaign's page.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SpinnerArc } from "@/components/jiggicons";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/components/outreach/outbox-format";

export type SegmentOption = { id: string; name: string; members: number };

export const SELECT_CLASS =
  "h-8 rounded-[4px] border border-input bg-background px-2.5 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-3 focus:ring-primary/15";

export const MAX_STEPS = 6;

/** One gap per follow-up, padded with the last gap (same rule as the server). */
export function padDays(days: number[], length: number): number[] {
  const need = Math.max(0, length - 1);
  const out = days.slice(0, need);
  const fill = out[out.length - 1] ?? 3;
  while (out.length < need) out.push(fill);
  return out;
}

/** Sequence length and follow-up gaps, shared by create and edit. */
export function StepsFields({
  length,
  days,
  onChange,
  disabled,
}: {
  length: number;
  days: number[];
  onChange: (length: number, days: number[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2">
      <label className="block">
        <span className="twenty-label">Emails in the sequence</span>
        <select
          className={cn(SELECT_CLASS, "mt-1 block w-full")}
          value={length}
          disabled={disabled}
          onChange={(e) => {
            const n = Number(e.target.value);
            onChange(n, padDays(days, n));
          }}
        >
          {Array.from({ length: MAX_STEPS }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n === 1 ? "1 email, no follow-ups" : `${n} emails: first + ${n - 1} follow-up${n > 2 ? "s" : ""}`}
            </option>
          ))}
        </select>
      </label>
      {length > 1 && (
        <fieldset>
          <legend className="twenty-label">Days to wait before each follow-up</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {padDays(days, length).map((d, i) => (
              <label key={i} className="flex items-center gap-1.5 text-sm text-fg-secondary">
                <span className="tabular-nums">#{i + 2}</span>
                <Input
                  type="number"
                  min={1}
                  max={60}
                  value={d}
                  disabled={disabled}
                  aria-label={`Days before email ${i + 2}`}
                  className="w-16"
                  onChange={(e) => {
                    const next = padDays(days, length);
                    next[i] = Math.max(1, Math.min(60, Math.trunc(Number(e.target.value) || 1)));
                    onChange(length, next);
                  }}
                />
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  );
}

export function CampaignsCreateDialog({
  open,
  onOpenChange,
  segments,
  defaults,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  segments: SegmentOption[];
  defaults: { sequenceLength: number; followUpDays: number[] };
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [length, setLength] = useState(Math.max(1, Math.min(MAX_STEPS, defaults.sequenceLength)));
  const [days, setDays] = useState(padDays(defaults.followUpDays, defaults.sequenceLength));
  const [segmentId, setSegmentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    const r = await api<{ campaign: { id: string } }>("/api/outreach/campaigns", {
      body: {
        name: name.trim(),
        brief: brief.trim() || null,
        sequenceLength: length,
        followUpDays: padDays(days, length),
        segmentId: segmentId || null,
      },
    });
    setBusy(false);
    if (!r.ok || !r.data) return setError(r.error ?? "Couldn't create the campaign.");
    onOpenChange(false);
    router.push(`/campaigns/${r.data.campaign.id}`);
  }

  return (
    <Dialog open={open} onOpenChange={(d) => onOpenChange(d.open)}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>New campaign</DialogTitle>
          <DialogDescription>It starts as a draft. Nothing is written or sent until you activate it.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            id="campaign-create"
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() && !busy) void create();
            }}
          >
            <label className="block">
              <span className="twenty-label">Name</span>
              <Input className="mt-1" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="Fintech founders, Q1" autoFocus />
            </label>
            <label className="block">
              <span className="twenty-label">Brief for the writer</span>
              <Textarea
                className="mt-1"
                rows={4}
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                maxLength={10000}
                placeholder="The angle, who it's for and what you want them to do. Scalar reads this before every email."
              />
            </label>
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
              <span className="twenty-label">Segment (optional)</span>
              <select className={cn(SELECT_CLASS, "mt-1 block w-full")} value={segmentId} onChange={(e) => setSegmentId(e.target.value)} disabled={busy}>
                <option value="">No segment, I&apos;ll add people by hand</option>
                {segments.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.members})
                  </option>
                ))}
              </select>
            </label>
            {error && <p className="text-xs text-destructive">{error}</p>}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" type="submit" form="campaign-create" disabled={!name.trim() || busy}>
            {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
            Create draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
