"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

import Link from "next/link";
import { useState } from "react";
import { useWorkspaceMarker } from "@/components/dashboard/account-controls";
import { useSalesRead } from "@/components/dashboard/use-sales-read";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Section, Loading, LoadError, ConfirmDialog, Row, Note } from "./kit";

type Status = {
  configured: boolean;
  enabled: boolean;
  revision: number;
  purgeAt: string | null;
  lastSyncAt: string | null;
  pending: number;
  oldest: string | null;
};
export function WorkGraph() {
  const marker = useWorkspaceMarker();
  const { row, problem, refresh } = useSalesRead<Status>("view=graph", "");
  const [change, confirm] = useState<boolean | null>(null);
  const [result, tell] = useState("");
  async function save() {
    if (change === null || !row) return "Refresh graph status.";
    try {
      const r = await workspaceFetch("/api/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(marker ? { "x-scalar-view": marker } : {}) },
        body: JSON.stringify({ action: "graph", data: { revision: row.revision, enabled: change } }),
      });
      const info = await r.json();
      if (!r.ok) {
        refresh();
        return info.error ?? "Could not change graph sharing.";
      }
      tell(
        change
          ? "Graph sharing enabled. Check the next successful sync below."
          : "Sharing stopped. Remote cleanup is pending.",
      );
      refresh();
    } catch {
      return "Could not confirm the change. Check the status before trying again.";
    }
  }
  return (
    <Section
      title="Project graph"
      description="Mirror sales tasks and prerequisites to the workspace’s Neo4j service. Scalar keeps the original records."
      flush
    >
      {!row ? (
        problem ? (
          <LoadError message={problem} onRetry={refresh} />
        ) : (
          <Loading label="Checking graph settings" />
        )
      ) : (
        <div className="divide-y divide-border">
          <Row
            label="Share work with Neo4j"
            hint={
              !row.configured
                ? "Service not connected"
                : !row.enabled
                  ? "Off"
                  : row.purgeAt
                    ? "Awaiting cleanup"
                    : "On"
            }
          >
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm text-fg-secondary">
                Only pseudonymous project and task identifiers, state, revision, dependency links and a
                workspace marker leave Scalar. Names, contact details, task titles and notes stay here.
              </p>
              <Switch
                aria-label="Share work with Neo4j"
                disabled={!row.configured}
                checked={row.configured && row.enabled}
                onCheckedChange={(v) => confirm(v)}
              />
            </div>
          </Row>
          <Row
            label="Last sync"
            hint={row.lastSyncAt ? new Date(row.lastSyncAt).toLocaleString() : "No confirmed sync"}
          >
            <div className="space-y-2">
              {row.purgeAt ? (
                <Note tone="muted">
                  Remote cleanup requested {new Date(row.purgeAt).toLocaleString()}. Check again after the
                  next sync.
                </Note>
              ) : row.configured && row.enabled ? (
                <p className="text-sm text-fg-secondary">
                  {row.pending.toLocaleString()} pending revisions
                  {row.oldest ? ", oldest from " + new Date(row.oldest).toLocaleString() : ""}.
                </p>
              ) : (
                <p className="text-sm text-fg-secondary">
                  Task dependencies and capacity plans work in Scalar even when graph sharing is off.
                </p>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  tell("");
                  refresh();
                }}
              >
                Refresh status
              </Button>
              {result && (
                <div role="status">
                  <Note tone="ok">{result}</Note>
                </div>
              )}
            </div>
          </Row>
          <Row label="Agent projects">
            <Link className="underline" href="/sales">
              Open projects
            </Link>
          </Row>
          <ConfirmDialog
            open={change !== null}
            onOpenChange={(v) => {
              if (!v) confirm(null);
            }}
            title={change ? "Share the project graph?" : "Stop sharing and remove the graph?"}
            description={
              change
                ? "The next sync will include eligible tasks in this workspace. Existing access controls on Neo4j apply."
                : "The next sync removes this workspace’s projected tasks and links. A single pseudonymous marker protects against late updates. Work in Scalar is unchanged."
            }
            confirmLabel={change ? "Enable sharing" : "Stop sharing"}
            destructive={!change}
            onConfirm={save}
          />
        </div>
      )}
    </Section>
  );
}
