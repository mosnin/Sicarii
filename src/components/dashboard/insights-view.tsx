"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Delete } from "@/components/jiggicons";
import { InsightPanel } from "@/components/dashboard/insight-panel";
import { playIconSound } from "@/lib/sounds";
import type { PanelAnswer } from "@/lib/panels/resolve";
import type { PanelDefinition } from "@/lib/panels/vocabulary";

export interface InsightItem {
  /** Null for a built-in panel, which cannot be removed. */
  id: string | null;
  title: string;
  describes: string;
  definition: PanelDefinition;
  answer: PanelAnswer;
  authorLabel?: string | null;
}

/** The Insights grid: the built-in panels, then the workspace's saved ones. */
export function InsightsView({ builtIn, saved }: { builtIn: InsightItem[]; saved: InsightItem[] }) {
  const router = useRouter();
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  async function remove(item: InsightItem) {
    if (!item.id || !confirm(`Remove "${item.title}"?`)) return;
    playIconSound(Delete);
    setRemoved((s) => new Set(s).add(item.id!));
    const res = await fetch(`/api/panels/${item.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) {
      setRemoved((s) => {
        const next = new Set(s);
        next.delete(item.id!);
        return next;
      });
      setError("Couldn't remove that panel.");
      return;
    }
    setError(null);
    router.refresh();
  }

  const shown = saved.filter((p) => p.id && !removed.has(p.id));
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {builtIn.map((p) => (
          <InsightPanel key={p.title} title={p.title} describes={p.describes} definition={p.definition} answer={p.answer} />
        ))}
      </div>
      {shown.length > 0 && (
        <div className="space-y-2">
          <h2 className="twenty-label">Saved</h2>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {shown.map((p) => (
              <InsightPanel
                key={p.id}
                title={p.title}
                describes={p.authorLabel ? `${p.describes}. By ${p.authorLabel}` : p.describes}
                definition={p.definition}
                answer={p.answer}
                action={
                  <button
                    type="button"
                    onClick={() => remove(p)}
                    aria-label={`Remove ${p.title}`}
                    className="flex size-7 shrink-0 items-center justify-center rounded-[4px] text-fg-tertiary transition-colors hover:bg-hover hover:text-foreground"
                  >
                    <Delete className="size-4" />
                  </button>
                }
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
