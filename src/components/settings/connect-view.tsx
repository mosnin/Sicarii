"use client";

// Moment 4, the handshake: the MCP URL, a ready-to-paste snippet per client,
// and a status line that polls every 3s and flips to "Connected" the moment
// an agent's first call reaches this workspace. Words, never a dot.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CopyField, LoadError, Loading, ago, api } from "./kit";

type Snippet = { label: string; where: string; text: string; url?: string };
type Status = {
  connected: boolean;
  firstCall: { createdAt: string; tool: string; actorLabel: string | null } | null;
  lastCall: { createdAt: string; tool: string; actorLabel: string | null; allowed: boolean } | null;
  lastSeenAt: string | null;
  via: { kind: "oauth" | "api_key"; name: string } | null;
  keys: { id: string; name: string; hint: string; lastUsedAt: string | null }[];
  mcpUrl: string;
  snippets: Record<"claudeCode" | "claudeDesktop" | "codex" | "cursor", Snippet>;
};

const TABS = ["claudeCode", "claudeDesktop", "codex", "cursor"] as const;
const POLL_MS = 3000;

export function ConnectView() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]>("claudeCode");
  // Whether the page opened before any agent had connected: then the first
  // call that arrives is "just now".
  const startedUnconnected = useRef<boolean | null>(null);
  const [justConnected, setJustConnected] = useState(false);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function tick() {
      const r = await api<Status>("/api/connect/status");
      if (!live) return;
      if (r.ok) {
        setStatus(r.data);
        setError(null);
        if (startedUnconnected.current === null) startedUnconnected.current = !r.data.connected;
        else if (startedUnconnected.current && r.data.connected) setJustConnected(true);
      } else {
        setError(r.error);
      }
      // Every 3s until the first call lands, then every 15s.
      timer = setTimeout(tick, r.ok && r.data.connected ? POLL_MS * 5 : POLL_MS);
    }
    void tick();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  if (!status) {
    return (
      <div className="rounded-2xl border border-border bg-card">
        {error ? <LoadError message={error} onRetry={() => location.reload()} /> : <Loading label="Getting your connection details" />}
      </div>
    );
  }

  const agent = status.firstCall?.actorLabel ?? status.lastCall?.actorLabel ?? status.via?.name ?? "your agent";
  const snippet = status.snippets[tab];

  return (
    <div className="space-y-6">
      <StatusLine status={status} agent={agent} justConnected={justConnected} />

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-foreground">Your MCP server</h2>
        <p className="text-sm text-fg-tertiary">One URL for every agent. It signs in over OAuth where the client supports it, or takes an API key as a Bearer token.</p>
        <CopyField value={status.mcpUrl} label="MCP URL" />
      </section>

      <section className="rounded-2xl border border-border bg-card">
        <div role="tablist" aria-label="Agent" className="flex gap-1 overflow-x-auto border-b border-border p-2">
          {TABS.map((t) => (
            <Button
              key={t}
              variant={tab === t ? "secondary" : "ghost"}
              size="sm"
              role="tab"
              id={`connect-tab-${t}`}
              aria-selected={tab === t}
              aria-controls="connect-panel"
              onClick={() => setTab(t)}
              className="shrink-0"
            >
              {status.snippets[t].label}
            </Button>
          ))}
        </div>
        <div role="tabpanel" id="connect-panel" aria-labelledby={`connect-tab-${tab}`} className="space-y-3 p-3">
          <p className="text-sm text-fg-secondary">{snippet.where}</p>
          {snippet.url && <CopyField value={snippet.url} label="connector URL" />}
          <CopyField value={snippet.text} label={`${snippet.label} config`} multiline />
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface px-2.5 py-2 text-sm">
            <span className="text-fg-secondary">
              Swap <code className="font-mono text-xs text-foreground">scl_your_key_here</code> for a key you create in Settings. It is shown once.
            </span>
            <Button variant="outline" size="sm" asChild>
              <Link href="/settings?tab=agent">Create a key</Link>
            </Button>
          </div>
        </div>
      </section>

      {status.keys.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-base font-semibold text-foreground">Your keys</h2>
          <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
            {status.keys.map((k) => (
              <li key={k.id} className="flex h-10 items-center gap-2 px-3 text-sm">
                <span className="min-w-0 truncate font-medium text-foreground">{k.name}</span>
                <code className="font-mono text-xs text-fg-tertiary">{k.hint}</code>
                <span className="ml-auto text-xs text-fg-tertiary">{k.lastUsedAt ? `used ${ago(k.lastUsedAt)}` : "not used yet"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function StatusLine({ status, agent, justConnected }: { status: Status; agent: string; justConnected: boolean }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex flex-wrap items-center gap-2 rounded-2xl border px-3 py-2.5 text-sm",
        status.connected ? "border-border bg-tag-green-bg" : "border-border bg-surface",
      )}
    >
      <Badge variant={status.connected ? "success" : "secondary"}>{status.connected ? "Connected" : "Waiting"}</Badge>
      {!status.connected ? (
        <span className="text-fg-secondary">No agent has called yet. Paste a snippet below; this line changes the moment its first call lands.</span>
      ) : justConnected ? (
        <span className="font-medium text-foreground">Connected: first call from {agent} just now.</span>
      ) : (
        <span className="text-fg-secondary">
          {status.lastCall ? (
            <>
              Last call from {status.lastCall.actorLabel ?? agent}, <span className="font-mono text-xs">{status.lastCall.tool}</span>, {ago(status.lastCall.createdAt)}.
            </>
          ) : (
            <>Last seen {ago(status.lastSeenAt)} via {status.via?.name ?? "an agent"}.</>
          )}
        </span>
      )}
    </div>
  );
}
