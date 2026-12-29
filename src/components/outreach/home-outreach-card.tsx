/**
 * HomeOutreachCard: the outbound loop on Home, bento friendly. How many
 * emails wait for you, how many replies need you, and whether Scalar is
 * sending, each linking to its screen. Server component: it reads through
 * the ops layer itself, so Home only places it:
 *
 *   <HomeOutreachCard userId={user.id} />
 *
 * Renders nothing when nothing waits, no reply needs you and no inbox is
 * connected (sending is not set up yet).
 */

import Link from "next/link";
import { ArrowRight } from "@/components/jiggicons";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { listConversations } from "@/lib/outreach/conversation-operations";
import { loadSendingSnapshot } from "@/components/outreach/sending-bar-data";

export async function HomeOutreachCard({ userId, className }: { userId: string; className?: string }) {
  const [s, needsYou] = await Promise.all([loadSendingSnapshot(userId), listConversations(userId, { filter: "needs_you", limit: 100 })]);
  const waiting = s.waiting + s.held;
  const replies = needsYou.length;
  if (waiting === 0 && replies === 0 && s.inboxes === 0) return null;

  const sending =
    s.inboxes === 0
      ? { label: "Not set up", variant: "secondary" as const, note: "Connect an inbox to send" }
      : s.paused
        ? { label: "Paused", variant: "warning" as const, note: s.pausedReason ?? "Paused" }
        : s.activeInboxes === 0
          ? { label: "Stopped", variant: "destructive" as const, note: "No inbox can send" }
          : { label: s.autopilot ? "Autopilot" : "On", variant: "success" as const, note: `${s.sentToday} of ${s.maxDailySends} sent today` };

  const rows = [
    { href: "/outbox", count: waiting, title: waiting === 1 ? "email waits for you" : "emails wait for you", sub: s.held ? `${s.held} held with reasons` : "Approve, edit or reject" },
    { href: "/inbox", count: replies, title: replies === 1 ? "reply needs you" : "replies need you", sub: "Scalar couldn't answer these alone" },
  ];

  return (
    <section aria-label="Outreach" className={cn("flex h-full flex-col rounded-2xl border border-border bg-card", className)}>
      <header className="flex h-10 items-center justify-between border-b border-border px-3">
        <h2 className="text-sm font-medium text-foreground">Outreach</h2>
        <Link href={s.inboxes === 0 ? "/settings?tab=inboxes" : "/outbox"} className="flex min-w-0 items-center gap-1.5 text-xs text-fg-tertiary hover:text-foreground">
          <span className="truncate">{sending.note}</span>
          <Badge variant={sending.variant}>{sending.label}</Badge>
        </Link>
      </header>
      <ul className="flex-1 divide-y divide-border">
        {rows.map((r) => (
          <li key={r.href}>
            <Link href={r.href} className="group flex items-center gap-3 px-3 py-2.5 hover:bg-hover focus-visible:bg-hover focus-visible:outline-none">
              <span className={cn("font-brand text-xl font-semibold tabular-nums", r.count ? "text-foreground" : "text-fg-light")}>{r.count}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground">{r.title}</span>
                <span className="block truncate text-xs text-fg-tertiary">{r.sub}</span>
              </span>
              <ArrowRight className="size-4 text-fg-light group-hover:text-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
