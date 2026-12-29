"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

export function SettingsPicker({
  active,
  tabs,
}: {
  active: string;
  tabs: readonly { id: string; label: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <label className="flex min-w-0 items-center gap-3 text-sm lg:hidden">
      <span className="text-fg-tertiary">Section</span>
      <select
        value={active}
        disabled={pending}
        aria-busy={pending}
        className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-foreground focus-visible:outline-2 focus-visible:outline-primary"
        onChange={(e) => {
          const next = tabs.find((t) => t.id === e.target.value);
          if (next)
            start(() => router.push("/settings?tab=" + encodeURIComponent(next.id), { scroll: false }));
        }}
      >
        {tabs.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
    </label>
  );
}
