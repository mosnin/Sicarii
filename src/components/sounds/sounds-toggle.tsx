"use client";

import { useSyncExternalStore } from "react";
import { Switch } from "@/components/ui/switch";
import { setSounds, soundsOn, subscribeSounds } from "@/lib/sounds";

/** The one Sounds setting: off by default, off silences every icon sound. */
export function SoundsToggle() {
  const on = useSyncExternalStore(subscribeSounds, soundsOn, () => false);

  return (
    <div className="flex min-h-10 items-center justify-between gap-3 px-3 text-sm">
      <span className="text-foreground">Sounds</span>
      <Switch checked={on} onCheckedChange={setSounds} aria-label="Sounds" />
    </div>
  );
}
