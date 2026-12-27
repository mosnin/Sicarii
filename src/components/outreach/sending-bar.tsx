"use client";

/**
 * SendingBar: one glance at whether Scalar can send right now. Sending on or
 * paused (with the reason and a Resume button), autopilot on or off, today's
 * sends against the cap, and office hours. Resume and autopilot ON are human
 * decisions: buttons here call the human-only REST routes, and autopilot ON
 * needs the typed word "autopilot". Data comes from the server
 * (sending-bar-data.ts). Changes refresh the visible queue.
 */

import { useState } from "react";
import Link from "next/link";
import { Pause, Send, SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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

export function SendingBar({
  snapshot,
  className,
  admin,
  refresh,
  pending,
}: {
  snapshot: SendingSnapshot;
  className?: string;
  admin: boolean;
  refresh: () => void;
  pending: boolean;
}) {
  const [busy, setBusy] = useState<"sending" | "autopilot" | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [word, setWord] = useState("");
  const [includeWaiting, coverWaiting] = useState(false);
  const [problem, explain] = useState("");

  const [more, showMore] = useState(false);
  const s = snapshot;
  const noInbox = s.inboxes === 0;

  async function toggleSending() {
    setBusy("sending");
    setNotice(null);
    const r = await api<{ paused: boolean }>("/api/outreach/sending", {
      body: { action: s.paused ? "resume" : "pause" },
    });
    setBusy(null);
    if (!r.ok) return setNotice({ tone: "error", text: r.error ?? "Couldn't change sending." });
    setNotice({
      tone: "info",
      text: r.data?.paused
        ? "Paused new sends. An in-flight delivery can still complete."
        : "Sending resumed.",
    });
    refresh();
  }

  async function setAutopilot(on: boolean) {
    if (busy) return;
    explain("");
    setBusy("autopilot");
    setNotice(null);
    const r = await api<{ autopilot: boolean; pulledBack: number }>("/api/outreach/settings/autopilot", {
      body: on ? { on: true, confirm: word.trim().toLowerCase(), includeWaiting } : { on: false },
    });
    setBusy(null);
    if (!r.ok) {
      const message = r.error ?? "Could not change autopilot.";
      if (on) explain(message);
      else setNotice({ tone: "error", text: message });
      return;
    }
    if (on) {
      setConfirmOpen(false);
      setWord("");
      setNotice({
        tone: "info",
        text: "Autopilot on. Eligible sequence emails can go out after checks. Replies need a reviewer.",
      });
    } else {
      const n = r.data?.pulledBack ?? 0;
      setNotice({
        tone: "info",
        text: n
          ? `Autopilot off. ${plural(n, "email")} pulled back to wait for you.`
          : "Autopilot off. Every email waits for you again.",
      });
    }
    refresh();
  }

  return (
    <section
      aria-label="Sending status"
      className={cn("overflow-hidden rounded-lg border border-border bg-card", className)}
    >
      {noInbox ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <p className="text-sm text-fg-secondary">
            <span className="font-medium text-foreground">No inbox connected.</span> Scalar can draft, but
            nothing sends until you connect one of your inboxes.
          </p>
          <Button size="sm" variant="outline" asChild>
            <Link href="/settings?tab=inboxes">Connect an inbox</Link>
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-px bg-border sm:grid-cols-2 lg:grid-cols-4 [&>*]:min-w-0 [&>*]:bg-card">
          <div className="flex items-center justify-between gap-1 px-2 py-1.5 sm:hidden">
            <span className="text-xs text-fg-secondary">
              <strong className="font-medium text-foreground">{s.paused ? "Paused" : "Sending on"}</strong> ·{" "}
              {s.sentToday}/{s.maxDailySends} used
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-expanded={more}
              onClick={() => showMore((v) => !v)}
            >
              {more ? "Less" : "Controls"}
            </Button>
            {!s.paused && (
              <Button size="sm" variant="outline" onClick={toggleSending} disabled={!!busy}>
                Pause
              </Button>
            )}
          </div>
          {/* Sending */}
          <div
            className={cn("flex items-center justify-between gap-2 px-3 py-2.5", !more && "max-sm:hidden")}
          >
            <div className="min-w-0">
              <p className="twenty-label">Sending</p>
              <div className="mt-1">
                <Badge variant={s.paused ? "warning" : "success"}>{s.paused ? "Paused" : "On"}</Badge>
              </div>
              {s.paused && s.pausedReason && (
                <p className="mt-1 text-xs text-fg-tertiary [overflow-wrap:anywhere]">{s.pausedReason}</p>
              )}
            </div>
            <Button
              size="sm"
              variant={s.paused ? "default" : "outline"}
              onClick={toggleSending}
              disabled={busy !== null || (s.paused && (!admin || pending))}
              title={s.paused && !admin ? "Only an admin can resume sending." : undefined}
            >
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
          <div
            className={cn("flex items-center justify-between gap-2 px-3 py-2.5", !more && "max-sm:hidden")}
          >
            <div className="min-w-0">
              <p className="twenty-label" id="autopilot-label">
                Autopilot
              </p>
              <p className="mt-1 text-sm text-foreground">
                {s.autopilot
                  ? s.autopilotIncludeWaiting
                    ? "On for waiting and new drafts"
                    : "On for new drafts"
                  : admin
                    ? "Off, approvals required"
                    : "Off, admin can enable"}
              </p>
            </div>
            <Switch
              aria-labelledby="autopilot-label"
              checked={s.autopilot}
              disabled={!!busy || (!s.autopilot && (!admin || pending))}
              aria-busy={busy === "autopilot"}
              onCheckedChange={(next) => {
                if (busy) return;
                if (next) {
                  setWord("");
                  explain("");
                  coverWaiting(false);
                  setConfirmOpen(true);
                } else void setAutopilot(false);
              }}
            />
          </div>

          {/* Today */}
          <div className={cn("px-3 py-2.5", !more && "max-sm:hidden")}>
            <p className="twenty-label">Daily limit used</p>
            <p className="mt-1 text-sm text-foreground">
              <span className="font-semibold tabular-nums">{s.sentToday.toLocaleString("en-US")}</span>
              <span className="text-fg-tertiary"> of {s.maxDailySends.toLocaleString("en-US")}</span>
              <span className="text-fg-tertiary"> · {s.roomToday.toLocaleString("en-US")} available</span>
            </p>
          </div>

          {/* Office hours */}
          <div className={cn("px-3 py-2.5", !more && "max-sm:hidden")}>
            <p className="twenty-label">Office hours</p>
            <p className="mt-1 text-sm text-foreground" suppressHydrationWarning>
              {s.window.open
                ? "Open now"
                : s.window.nextOpening
                  ? `Closed, opens ${fmtDateTime(s.window.nextOpening)}`
                  : "Closed, no hours set"}
            </p>
            <p
              className="text-xs text-fg-tertiary"
              title="Office hours apply in each recipient's own time zone. Replies never wait."
            >
              {hourLabel(s.window.startHour)} to {hourLabel(s.window.endHour)}, {daysLabel(s.window.days)},
              recipient&apos;s time
            </p>
          </div>
        </div>
      )}

      {s.inboxProblems.length > 0 && !noInbox && (
        <details className="border-t border-border px-3 py-1.5 text-xs text-fg-secondary">
          <summary className="cursor-pointer">
            {s.inboxProblems.length === s.inboxes
              ? "No active inboxes"
              : plural(s.inboxProblems.length, "inactive inbox", "inactive inboxes")}{" "}
            · Check settings
          </summary>
          <ul className="mt-2 max-h-40 space-y-1 overflow-auto">
            {s.inboxProblems.map((p) => (
              <li key={p.email}>
                <strong className="font-medium text-foreground">{p.email}</strong> · {p.reason}
              </li>
            ))}
          </ul>
          <Link
            href="/settings?tab=inboxes"
            className="mt-2 inline-block text-primary underline-offset-4 hover:underline"
          >
            Manage inboxes
          </Link>
        </details>
      )}

      {notice && (
        <p
          role="status"
          className={cn(
            "border-t border-border px-3 py-2 text-xs",
            notice.tone === "error" ? "text-destructive" : "text-fg-secondary",
          )}
        >
          {notice.text}
        </p>
      )}

      <Dialog
        open={confirmOpen}
        onOpenChange={(d) => {
          if (!busy) setConfirmOpen(d.open);
        }}
      >
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Turn on autopilot?</DialogTitle>
            <DialogDescription>
              Eligible new sequence drafts can go out without your click, within office hours and daily
              limits. Replies, lead answers and withdrawn approvals still need review. Turning this off stops
              new automatic approvals and withdraws those still waiting for a sending slot.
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
              <div className="mb-4 flex items-start gap-2 text-sm">
                <Checkbox
                  aria-labelledby="cover-waiting"
                  checked={includeWaiting}
                  disabled={!!busy}
                  onCheckedChange={(v) => coverWaiting(v.checked === true)}
                  className="mt-0.5"
                />
                <span id="cover-waiting">
                  Include eligible sequence drafts already waiting in this workspace
                </span>
              </div>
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
              {problem && (
                <p className="mt-2 text-sm text-destructive" role="alert">
                  {problem}
                </p>
              )}
            </form>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => setConfirmOpen(false)}>
              Keep it off
            </Button>
            <Button
              size="sm"
              type="submit"
              form="autopilot-confirm"
              disabled={word.trim().toLowerCase() !== CONFIRM_WORD || busy !== null}
            >
              {busy === "autopilot" && <SpinnerArc animate="none" className="size-4 animate-spin" />}
              Turn on autopilot
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
