"use client";

// Settings > Agent: the kill switch (off refuses every agent call, keys are
// kept), whether agents may buy credits, and the agent call log. Human
// session REST only; no agent can reach these switches.

import { useState } from "react";
import styles from "./agent-access.module.css";
import Link from "next/link";
import { Bot } from "@/components/jiggicons";
import { ConnectedApps } from "./connected-apps";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog, CopyField, LoadError, Loading, Note, Row, Section, ago, api, useLoad } from "./kit";

type Call = {
  id: string;
  actorId: string | null;
  actorLabel: string | null;
  tool: string;
  allowed: boolean;
  reason: string | null;
  outcome: "succeeded" | "failed" | "admitted" | "denied" | null;
  surface: "internal" | "mcp" | null;
  durationMs: number | null;
  traceId?: string | null;
  createdAt: string;
};
type Access = {
  enabled: boolean;
  mayBuy: boolean;
  calls: Call[];
  nextBefore: string | null;
  refusedCount: number;
  totalCount: number;
};

const PAGE = 25;

export function AgentAccessSection({ admin, personalOnly }: { admin: boolean; personalOnly?: boolean }) {
  // A stack of cursors: [] is the newest page.
  const [cursors, setCursors] = useState<string[]>([]);
  const before = cursors[cursors.length - 1];
  const access = useLoad<Access>(
    `/api/agent-access?limit=${PAGE}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
  );
  const [offOpen, setOffOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const d = access.error ? null : access.data;
  const disabled = !admin || Boolean(busy) || access.loading;

  async function set(body: { enabled?: boolean; mayBuy?: boolean }, label: string) {
    if (!admin || busy || access.loading || access.error)
      return "Reload the access settings before making a change.";
    setBusy(label);
    setErr(null);
    const r = await api<{ enabled: boolean; mayBuy: boolean }>("/api/agent-access", {
      method: "POST",
      json: body,
    });
    setBusy(null);
    if (!r.ok) {
      setErr(r.error);
      return r.error;
    }
    if (d) access.setData({ ...d, ...r.data });
  }

  return (
    <div className="space-y-8">
      <Section
        title="Agent access"
        description={
          admin
            ? "Control access for every agent in this Admetos workspace."
            : "Only an Admetos workspace admin can change agent access and spending."
        }
        action={
          <Button
            size="sm"
            variant="outline"
            disabled={access.loading || Boolean(busy)}
            onClick={() => (cursors.length ? setCursors([]) : void access.reload())}
          >
            Refresh activity
          </Button>
        }
        flush
      >
        {!d && access.loading ? (
          <Loading />
        ) : !d && access.error ? (
          <LoadError message={access.error} onRetry={access.reload} />
        ) : d ? (
          <div className="divide-y divide-border">
            <Row label="Agents may use Scalar" hint={d.enabled ? "On" : "Off: every agent call is refused"}>
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm text-fg-secondary">
                  Turning this off blocks new calls and puts active agent work on hold. Keys and sign-ins stay
                  connected.
                </p>
                <Switch
                  disabled={disabled}
                  checked={d.enabled}
                  aria-label="Agents may use Scalar"
                  aria-busy={busy === "enabled"}
                  onCheckedChange={(next) =>
                    next ? void set({ enabled: true }, "enabled") : setOffOpen(true)
                  }
                />
              </div>
            </Row>
            <Row label="Allow agent spending" hint={d.mayBuy ? "On" : "Off"}>
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm text-fg-secondary">
                  Allow paid lookups, drafts, agent purchases and scheduled shared wallet charges.
                  Admetos approvals and budget limits still apply.
                </p>
                <Switch
                  disabled={disabled || !d.enabled}
                  checked={d.mayBuy}
                  aria-label="Allow agent spending"
                  aria-busy={busy === "mayBuy"}
                  onCheckedChange={(next) => void set({ mayBuy: next }, "mayBuy")}
                />
              </div>
            </Row>
            {err && (
              <div className="px-3 py-2">
                <Note tone="error">{err}</Note>
              </div>
            )}
          </div>
        ) : null}
      </Section>

      <ConnectedApps admin={admin} personalOnly={personalOnly} />

      <Section
        title="Agent calls"
        description={
          d
            ? `${d.totalCount.toLocaleString()} calls, ${d.refusedCount.toLocaleString()} refused.`
            : "Every call an agent made, allowed or refused."
        }
        flush
      >
        {!d && access.loading ? (
          <Loading />
        ) : !d && access.error ? (
          <LoadError message={access.error} onRetry={access.reload} />
        ) : !d || d.calls.length === 0 ? (
          <EmptyState
            icon={Bot}
            title="No agent calls yet"
            description="Connect an agent and its calls show up here, with who made them and anything Scalar refused."
            action={
              <Button variant="outline" asChild>
                <Link href="/connect">Connect an agent</Link>
              </Button>
            }
          />
        ) : (
          <>
            <div className={styles.calls}>
              <table aria-label="Agent calls" className="twenty-table">
                <thead>
                  <tr>
                    <th>Tool</th>
                    <th>Result</th>
                    <th>Agent</th>
                    <th>When</th>
                  </tr>
                </thead>
                <tbody>
                  {d.calls.map((c) => (
                    <tr key={c.id}>
                      <td className="text-xs text-foreground">
                        <code>{c.tool === "internal_agent" ? "Assistant turn" : c.tool}</code>
                        {c.surface && (
                          <p className="mt-0.5 text-fg-secondary">
                            {c.surface === "internal" ? "In app" : "MCP"}
                            {c.durationMs != null && " · " + c.durationMs.toLocaleString() + " ms"}
                          </p>
                        )}
                      </td>
                      <td className="max-w-80">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Badge
                            variant={
                              !c.allowed || c.outcome === "failed"
                                ? "destructive"
                                : c.outcome === "succeeded"
                                  ? "success"
                                  : "secondary"
                            }
                          >
                            {!c.allowed
                              ? "Refused"
                              : c.outcome === "failed"
                                ? "Failed"
                                : c.outcome === "succeeded"
                                  ? "Succeeded"
                                  : c.outcome === "admitted"
                                    ? "Started"
                                    : "Allowed"}
                          </Badge>
                          {c.reason && (
                            <span className="truncate text-xs text-fg-tertiary" title={c.reason}>
                              {c.reason}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap text-fg-secondary">
                        {c.actorLabel ?? "Unknown agent"}
                      </td>
                      <td
                        className="whitespace-nowrap text-right text-xs tabular-nums text-fg-tertiary"
                        title={new Date(c.createdAt).toLocaleString()}
                      >
                        {ago(c.createdAt)}
                        {admin && c.traceId && (
                          <details className={styles.trace}>
                            <summary>Trace</summary>
                            <div>
                              <CopyField label="trace ID" value={c.traceId} />
                            </div>
                          </details>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-border px-3 py-2">
              <span className="mr-auto text-xs text-fg-tertiary">Page {cursors.length + 1}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={cursors.length === 0 || access.loading || Boolean(busy)}
                onClick={() => setCursors((c) => c.slice(0, -1))}
              >
                Newer
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!d.nextBefore || access.loading || Boolean(busy)}
                onClick={() => d.nextBefore && setCursors((c) => [...c, d.nextBefore!])}
              >
                Older
              </Button>
            </div>
          </>
        )}
      </Section>

      <ConfirmDialog
        open={offOpen}
        onOpenChange={setOffOpen}
        title="Turn off agent access?"
        description="Scalar will block new calls and hold active agent tasks for review. An action already sent to a provider may still finish. Turning access back on does not requeue work."
        confirmLabel="Turn off"
        destructive
        onConfirm={() => set({ enabled: false }, "enabled")}
      />
    </div>
  );
}
