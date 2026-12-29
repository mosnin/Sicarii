"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useWorkspaceMarker } from "@/components/dashboard/account-controls";
import { Button } from "@/components/ui/button";
import type { SubscriptionCheck } from "@/lib/admetos/subscriptions";
import { api } from "./kit";

export function RefreshChecks() {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      disabled={pending}
      aria-busy={pending}
      onClick={() => start(() => router.refresh())}
    >
      {pending ? "Refreshing..." : "Refresh checks"}
    </Button>
  );
}

function counts(r: SubscriptionCheck) {
  const notes: string[] = [];
  if (r.paused) notes.push(r.paused + " paused");
  if (r.disabled) notes.push(r.disabled + " disabled");
  if (r.unmatched) notes.push(r.unmatched + " unmatched");
  if (r.repeated) notes.push(r.repeated + " duplicates");
  if (r.failing) notes.push(r.failing + " reporting failures");
  if (r.held !== null && r.inFlight !== null) notes.push(r.held + " held", r.inFlight + " in flight");
  else notes.push("queue counts unavailable");
  return notes.join(", ") + ".";
}

export function CheckEvents() {
  const marker = useWorkspaceMarker();
  return <Remote key={marker} marker={marker} />;
}

function Remote({ marker }: { marker?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [result, show] = useState<{ row: SubscriptionCheck; at: string }>();
  async function check() {
    if (busy) return;
    setBusy(true);
    fail("");
    show(undefined);
    const r = await api<SubscriptionCheck>("/api/settings/events", {
      cache: "no-store",
      headers: marker ? { "x-scalar-view": marker } : {},
    });
    if (r.ok) show({ row: r.data, at: new Date().toISOString().slice(11, 19) });
    else fail(r.error);
    setBusy(false);
  }
  return (
    <div className="contents">
      <Button
        className="justify-self-start sm:justify-self-end"
        type="button"
        size="sm"
        variant="outline"
        onClick={check}
        disabled={busy}
        aria-busy={busy}
      >
        {busy ? "Checking Events..." : "Check Events"}
      </Button>
      <div
        role="status"
        aria-live="polite"
        className="col-span-full min-w-0 border-t border-border pt-2 text-sm text-fg-secondary empty:hidden"
      >
        {error ? (
          <p className="text-destructive">{error}</p>
        ) : (
          result && (
            <>
              <p className="font-medium text-foreground">
                {result.row.active} of {result.row.required} event types active
              </p>
              <p>
                Checked at {result.at} UTC. {counts(result.row)}
              </p>
              {result.row.active !== result.row.required ||
              result.row.unmatched ||
              result.row.failing ||
              result.row.repeated ||
              result.row.held ? (
                <a href="https://docs.admetos.si/scalar/integrations" className="text-primary-ink underline">
                  Review delivery and recovery
                </a>
              ) : null}
            </>
          )
        )}
      </div>
    </div>
  );
}
