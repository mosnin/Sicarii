"use client";

/**
 * SendingBar: one glance at whether Scalar can send right now. Sending on or
 * paused (with the reason and a Resume button), autopilot on or off, today's
 * sends against the cap, and office hours. Resume and autopilot ON are human
 * decisions: buttons here call the human-only REST routes, and autopilot ON
 * needs the typed word "autopilot". Data comes from the server
 * (sending-bar-data.ts); every action ends in router.refresh().
 */

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Pause, Send, SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { api, fmtDateTime, plural } from "@/components/outreach/outbox-format";
import type { SendingSnapshot } from "@/components/outreach/sending-bar-data";

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CONFIRM_WORD = "autopilot";

function hourLabel(h: number): string {
  if (h === 0 || h === 24) return "12 AM";
  if (h === 12) return "12 PM";
  return h < 12 ? `${h} AM` : `${h - 12} PM`;
}

function daysLabel(days: number[]): string {
  const sorted = [...days].sort();
  if (sorted.join() === "1,2,3,4,5") return "Mon to Fri";
  if (sorted.length === 7) return "every day";
  return sorted.map((d) => DAY[d]).join(", ");
}

export function SendingBar({ snapshot, className }: { snapshot: SendingSnapshot; className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"sending" | "autopilot" | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [word, setWord] = useState("");

  const s = snapshot;
  const noInbox = s.inboxes === 0;

  async function toggleSending() {
    setBusy("sending");
    setNotice(null);
    const r = await api<{ paused: boolean }>("/api/outreach/sending", { body: { action: s.paused ? "resume" : "pause" } });
    setBusy(null);
    if (!r.ok) return setNotice({ tone: "error", text: r.error ?? "Couldn't change sending." });
    setNotice({ tone: "info", text: r.data?.paused ? "Sending paused. Nothing leaves until you resume." : "Sending resumed." });
    router.refresh();
  }

  async function setAutopilot(on: boolean) {
    setBusy("autopilot");
    setNotice(null);
    const r = await api<{ autopilot: boolean; pulledBack: number }>("/api/outreach/settings/autopilot", {
      body: on ? { on: true, confirm: word.trim().toLowerCase() } : { on: false },
    });
    setBusy(null);
    if (!r.ok) return setNotice({ tone: "error", text: r.error ?? "Couldn't change autopilot." });
    if (on) {
      setConfirmOpen(false);
      setWord("");
      setNotice({ tone: "info", text: "Autopilot on. Emails that pass every check now go out without your click." });
    } else {
      const n = r.data?.pulledBack ?? 0;
      setNotice({
        tone: "info",
        text: n ? `Autopilot off. ${plural(n, "email")} pulled back to wait for you.` : "Autopilot off. Every email waits for you again.",
      });
    }
    router.refresh();
  }

  return (
    <section aria-label="Sending status" className={cn("overflow-hidden rounded-2xl border border-border bg-card", className)}>
      {noInbox ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <p className="text-sm text-fg-secondary">
            <span className="font-medium text-foreground">No inbox connected.</span> Scalar can draft, but nothing sends until you connect
            one of your inboxes.
          </p>
          <Button size="sm" variant="outline" asChild>
            <Link href="/settings?tab=inboxes">Connect an inbox</Link>
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-px bg-border sm:grid-cols-2 lg:grid-cols-4 [&>*]:min-w-0 [&>*]:bg-card">
          {/* Sending */}
          <div className="flex items-center justify-between gap-2 px-3 py-2.5">
            <div className="min-w-0">
              <p className="twenty-label">Sending</p>
              <div className="mt-1">
                <Badge variant={s.paused ? "warning" : "success"}>{s.paused ? "Paused" : "On"}</Badge>
              </div>
              {s.paused && s.pausedReason && <p className="mt-1 line-clamp-2 text-xs text-fg-tertiary">{s.pausedReason}</p>}
            </div>
            <Button size="sm" variant={s.paused ? "default" : "outline"} onClick={toggleSending} disabled={busy !== null}>
              {busy === "sending" ? (
                <SpinnerArc animate="none" className="size-4 animate-spin" />
              ) : s.paused ? (
                <Send className="size-4" />
              ) : (
                <Pause className="size-4" />
              )}
              {s.paused ? "Resume" : "Pause"}
            </Button>
          </div>

          {/* Autopilot */}
          <div className="flex items-center justify-between gap-2 px-3 py-2.5">
            <div className="min-w-0">
              <p className="twenty-label" id="autopilot-label">
                Autopilot
              </p>
              <p className="mt-1 truncate text-sm text-foreground">{s.autopilot ? "On: checked emails go out" : "Off: every email waits for you"}</p>
            </div>
            <Switch
              aria-labelledby="autopilot-label"
              checked={s.autopilot}
              aria-busy={busy === "autopilot"}
              onCheckedChange={(next) => {
                if (busy) return;
                if (next) {
                  setWord("");
                  setConfirmOpen(true);
                } else void setAutopilot(false);
              }}
            />
          </div>

          {/* Today */}
          <div className="px-3 py-2.5">
            <p className="twenty-label">Sent today</p>
            <p className="mt-1 text-sm text-foreground">
              <span className="font-semibold tabular-nums">{s.sentToday.toLocaleString("en-US")}</span>
              <span className="text-fg-tertiary"> of {s.maxDailySends.toLocaleString("en-US")}</span>
              <span className="text-fg-tertiary"> · room for {s.roomToday.toLocaleString("en-US")} more</span>
            </p>
          </div>

          {/* Office hours */}
          <div className="px-3 py-2.5">
            <p className="twenty-label">Office hours</p>
            <p className="mt-1 truncate text-sm text-foreground" suppressHydrationWarning>
              {s.window.open ? "Open now" : s.window.nextOpening ? `Closed, opens ${fmtDateTime(s.window.nextOpening)}` : "Closed, no hours set"}
            </p>
            <p className="truncate text-xs text-fg-tertiary" title="Office hours apply in each recipient's own time zone. Replies never wait.">
              {hourLabel(s.window.startHour)} to {hourLabel(s.window.endHour)}, {daysLabel(s.window.days)}, recipient&apos;s time
            </p>
          </div>
        </div>
      )}

      {s.inboxProblems.length > 0 && !noInbox && (
        <p className="border-t border-border px-3 py-2 text-xs text-fg-secondary">
          {s.inboxProblems.length === s.inboxes ? "No inbox is sending. " : ""}
          {s.inboxProblems.map((p) => `${p.email}: ${p.reason}`).join(" · ")}.{" "}
          <Link href="/settings?tab=inboxes" className="text-primary underline-offset-4 hover:underline">
            Fix in Settings
          </Link>
        </p>
      )}

      {notice && (
        <p role="status" className={cn("border-t border-border px-3 py-2 text-xs", notice.tone === "error" ? "text-destructive" : "text-fg-secondary")}>
          {notice.text}
        </p>
      )}

      <Dialog open={confirmOpen} onOpenChange={(d) => setConfirmOpen(d.open)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Turn on autopilot?</DialogTitle>
            <DialogDescription>
              First emails, follow-ups and last notes that pass every check will go out without your click, inside office hours and under
              today&apos;s cap. Replies and lead answers still wait for you. You can turn it off any time and unsent emails come back.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <form
              id="autopilot-confirm"
              onSubmit={(e) => {
                e.preventDefault();
                if (word.trim().toLowerCase() === CONFIRM_WORD) void setAutopilot(true);
              }}
            >
              <label htmlFor="autopilot-word" className="text-sm text-fg-secondary">
                Type <span className="font-mono text-foreground">autopilot</span> to confirm
              </label>
              <Input
                id="autopilot-word"
                className="mt-1.5"
                value={word}
                onChange={(e) => setWord(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
              />
            </form>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirmOpen(false)}>
              Keep it off
            </Button>
            <Button size="sm" type="submit" form="autopilot-confirm" disabled={word.trim().toLowerCase() !== CONFIRM_WORD || busy !== null}>
              {busy === "autopilot" && <SpinnerArc animate="none" className="size-4 animate-spin" />}
              Turn on autopilot
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
