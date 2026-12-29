"use client";

import { useEffect, useState } from "react";
import type { Connections } from "@/lib/oauth-client/connections";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog, LoadError, Loading, Note, Section, ago, api, useLoad } from "./kit";

type Scope = "personal" | "workspace";
type Item = Connections["items"][number];
const endpoint = "/api/agent-access/connections";
const displayTime = (value: string) =>
  new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function ConnectedApps({ admin, personalOnly = false }: { admin: boolean; personalOnly?: boolean }) {
  const [scope, setScope] = useState<Scope>(personalOnly ? "personal" : "workspace");
  return (
    <Section
      title="Connected apps"
      id="connected-apps"
      description={
        scope === "personal"
          ? "Apps you approved for your personal account. Only you can see these connections."
          : admin
            ? "Direct OAuth access to this workspace. Admins can disconnect any app listed here."
            : "Apps you approved for this workspace. Your admin can also disconnect them."
      }
      flush
    >
      {!personalOnly && (
        <div
          role="group"
          aria-label="Connections for"
          className="flex flex-wrap gap-1 border-b border-border p-2"
        >
          {(["workspace", "personal"] as const).map((id) => (
            <Button
              type="button"
              key={id}
              size="sm"
              variant={scope === id ? "secondary" : "ghost"}
              aria-pressed={scope === id}
              onClick={() => setScope(id)}
            >
              {id === "workspace" ? "Workspace" : "Personal"}
            </Button>
          ))}
        </div>
      )}
      <ConnectionPage key={scope} scope={scope} />
    </Section>
  );
}

function ConnectionPage({ scope }: { scope: Scope }) {
  const [pages, setPages] = useState<string[]>([]);
  const [pending, setPending] = useState<Item | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const cursor = pages.at(-1);
  const { data, loading, error, reload } = useLoad<Connections>(
    endpoint + "?scope=" + scope + (cursor ? "&before=" + encodeURIComponent(cursor) : ""),
  );
  useEffect(() => {
    const check = () => {
      if (!document.hidden && !pending) void reload();
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [reload, pending]);

  async function remove() {
    if (!pending) return "Choose an app first.";
    const r = await api<{ disconnected: boolean }>(endpoint, {
      method: "POST",
      json: { scope, id: pending.id },
    });
    if (!r.ok) return r.error;
    if (!r.data?.disconnected) return "Refresh to confirm this connection.";
    setNotice(pending.app + " disconnected.");
    if (pages.length) setPages([]);
    else await reload();
  }
  const items = data?.items ?? [];
  return (
    <>
      {notice && (
        <div className="border-b border-border p-3" role="status">
          <Note tone="ok">{notice}</Note>
        </div>
      )}
      {loading ? (
        <Loading label="Loading connected apps" />
      ) : error ? (
        <LoadError message={error} onRetry={reload} />
      ) : items.length === 0 ? (
        <p className="p-3 text-sm text-fg-secondary">
          {scope === "personal" ? "No personal apps connected." : "No active app connections to show."}
        </p>
      ) : (
        <ul className="divide-y divide-border" aria-label="Connected applications">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0 flex-[1_1_20rem] wrap-anywhere">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <bdi className="text-sm font-medium text-foreground">{item.app}</bdi>
                  <span className="text-xs text-fg-tertiary">{item.host}</span>
                </div>
                <p className="mt-1 text-xs text-fg-secondary">
                  <bdi>{item.actor}</bdi> approved{" "}
                  <time dateTime={item.approved} title={displayTime(item.approved)}>
                    {ago(item.approved)}
                  </time>
                  {" · "}
                  {item.used ? (
                    <>
                      Last used{" "}
                      <time title={displayTime(item.used)} dateTime={item.used}>
                        {ago(item.used)}
                      </time>
                    </>
                  ) : (
                    "No use recorded"
                  )}
                </p>
                <details className="mt-1 text-xs text-fg-secondary">
                  <summary className="w-fit cursor-pointer py-1 text-fg-secondary hover:text-foreground">
                    Permissions and expiry
                  </summary>
                  <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                    <dt>Reference</dt>
                    <dd className="font-mono">{item.id.slice(-8)}</dd>
                    <dt>Access</dt>
                    <dd>{item.scopes.join(", ")}</dd>
                    <dt>Registration</dt>
                    <dd>{item.registration === "metadata" ? "Public metadata" : "Self-registered"}</dd>
                    <dt>Approved</dt>
                    <dd>{displayTime(item.approved)}</dd>
                    {item.expiry && (
                      <>
                        <dt>{item.status === "Renewable" ? "Renew by" : "Expires"}</dt>
                        <dd>{displayTime(item.expiry)}</dd>
                      </>
                    )}
                  </dl>
                </details>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">{item.status}</Badge>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!!pending}
                  aria-label={"Disconnect " + item.app}
                  onClick={() => {
                    setNotice(null);
                    setPending(item);
                  }}
                >
                  Disconnect
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setNotice(null);
            void reload();
          }}
          disabled={loading}
          aria-label="Refresh connected apps"
        >
          Refresh
        </Button>
        {(pages.length > 0 || data?.next) && (
          <>
            <span className="ml-auto text-xs text-fg-tertiary">Page {pages.length + 1}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={loading || !pages.length}
              onClick={() => setPages((p) => p.slice(0, -1))}
            >
              Previous
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={loading || !data?.next}
              onClick={() => {
                const next = data?.next;
                if (next) setPages((p) => [...p, next]);
              }}
            >
              Next
            </Button>
          </>
        )}
      </div>
      <ConfirmDialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title="Disconnect app?"
        destructive
        confirmLabel="Disconnect"
        onConfirm={remove}
        description={
          <span className="wrap-anywhere">
            {pending && (
              <>
                <bdi>{pending.actor}</bdi> approved <bdi>{pending.app}</bdi> ({pending.host}) on{" "}
                {displayTime(pending.approved)} (reference {pending.id.slice(-8)}). Disconnecting revokes this{" "}
                {scope} connection and holds its assigned work. Other approvals and API keys stay active.
              </>
            )}
          </span>
        }
      />
    </>
  );
}
