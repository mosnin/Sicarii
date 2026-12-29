"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

/**
 * AutoRadarToggle - the visible consent control for the away-window Radar. On by
 * default so The Pulse guarantee holds; turning it off PATCHes /api/settings,
 * which pauses the user's auto-seeded ICP monitor (a real off switch, not a
 * cosmetic preference).
 */

import { useState } from "react";
import { Switch } from "@/components/ui/switch";

export function AutoRadarToggle({ initialOn }: { initialOn: boolean }) {
  const [on, setOn] = useState(initialOn);
  const [saving, setSaving] = useState(false);

  async function toggle() {
    if (saving) return;
    const next = !on;
    setOn(next); // optimistic
    setSaving(true);
    try {
      const res = await workspaceFetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoRadar: next }),
      });
      if (!res.ok) setOn(!next); // revert on failure
    } catch {
      setOn(!next);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">Weekly ICP radar</p>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Your agent scans for new matches to your ICP every week, so there&apos;s
          something new when you return. Bounded by your credits; pause anytime.
        </p>
      </div>
      <Switch
        checked={on}
        onCheckedChange={toggle}
        aria-label="Weekly ICP radar"
        aria-busy={saving}
      />
    </div>
  );
}
