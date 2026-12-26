"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { AgentColorPicker, AgentFace } from "@/components/agent-orb/agent-face";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  ConfirmDialog,
  CopyField,
  LoadError,
  Loading,
  Note,
  Section,
  ago,
  api,
  useLoad,
} from "@/components/settings/kit";

type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  last4: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  orbColor: string | null;
};

type KeyList = { keys: ApiKey[] };
type Issued = { key: ApiKey; plaintext: string };
type Notice = { tone: "ok" | "error"; text: string };

export function ApiKeysManager({ admin }: { admin: boolean }) {
  const list = useLoad<KeyList>("/api/keys");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [selected, setSelected] = useState<ApiKey | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [history, setHistory] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const keys = list.data?.keys ?? [];
  const active = keys.filter((k) => !k.revokedAt);
  const revoked = keys.length - active.length;
  const disabled = !admin || busy || list.loading || Boolean(list.error);

  // A returned secret lives only in this component, for this activation.
  useEffect(() => {
    if (!issued) return;
    function forget() {
      setIssued(null);
      setNotice({ tone: "ok", text: "The secret is hidden. Revoke the key if you did not save it." });
    }
    const timeout = setTimeout(forget, 300_000);
    window.addEventListener("pagehide", forget);
    return () => {
      window.removeEventListener("pagehide", forget);
      clearTimeout(timeout);
    };
  }, [issued]);

  async function change<T>(request: () => Promise<T>): Promise<T | undefined> {
    if (disabled || locked.current) return;
    locked.current = true;
    setBusy(true);
    setNotice(null);
    try {
      return await request();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function create() {
    if (issued || !name.trim()) return;
    await change(async () => {
      const res = await api<Issued>("/api/keys", { method: "POST", json: { name: name.trim() } });
      if (!res.ok) {
        setNotice({
          tone: "error",
          text:
            res.status === 0 || res.status >= 500
              ? "Creation could not be confirmed. Refresh the list and revoke any unexpected key before retrying."
              : res.error,
        });
        return;
      }
      setIssued(res.data);
      setName("");
      list.setData((previous) => ({ keys: [res.data.key, ...(previous?.keys ?? [])] }));
    });
  }

  async function revoke() {
    if (!selected || disabled || locked.current) return "Refresh the list and try again.";
    return change(async () => {
      const res = await api("/api/keys/" + encodeURIComponent(selected.id), { method: "DELETE" });
      if (!res.ok) return res.error;
      if (issued?.key.id === selected.id) setIssued(null);
      setNotice({ tone: "ok", text: `Revoked ${selected.name}. Review any work on hold in Sales desk.` });
      list.setData(
        (previous) =>
          previous && {
            keys: previous.keys.map((k) =>
              k.id === selected.id ? { ...k, revokedAt: new Date().toISOString() } : k,
            ),
          },
      );
      await list.reload();
    });
  }

  async function recolour(key: ApiKey, orbColor: string | null) {
    if (key.orbColor === orbColor) return;
    const renderColor = (next: string | null) =>
      list.setData(
        (previous) =>
          previous && {
            keys: previous.keys.map((k) => (k.id === key.id ? { ...k, orbColor: next } : k)),
          },
      );
    await change(async () => {
      renderColor(orbColor);
      const r = await api<{ orbColor: string | null }>("/api/keys/" + encodeURIComponent(key.id), {
        method: "PATCH",
        json: { orbColor },
      });
      if (!r.ok) {
        renderColor(key.orbColor);
        setNotice({ tone: "error", text: r.error });
        return;
      }
      renderColor(r.data.orbColor);
      setNotice({ tone: "ok", text: `Updated the color for ${key.name}.` });
    });
  }
  return (
    <Section
      title="Workspace API keys"
      description={
        admin
          ? "Use a separate key for each integration. Keys grant access to this workspace's CRM. Use Admetos MCP for scoped access, governed spending and approval."
          : "An Admetos workspace admin manages these keys. Only the key name, masked ID and usage are shown here."
      }
      action={
        <Button variant="outline" size="sm" disabled={busy || list.loading} onClick={list.reload}>
          Refresh keys
        </Button>
      }
      flush
    >
      {list.error && <LoadError message={list.error} onRetry={list.reload} />}
      {!list.data && list.loading && <Loading label="Loading API keys" />}
      {list.data && !list.error && (
        <div className="divide-y divide-border">
          {admin &&
            (issued ? (
              <div className="space-y-2 p-3" role="region" aria-label="New API key">
                <p className="break-words text-sm font-medium">Save the key for {issued.key.name}</p>
                <p className="text-xs text-fg-secondary">
                  Store it in your secret manager. It disappears in five minutes or when you leave this page.
                </p>
                <CopyField label="key" value={issued.plaintext} multiline />
                <Button
                  size="sm"
                  onClick={() => {
                    setIssued(null);
                    setNotice({ tone: "ok", text: "Key created. The secret is hidden." });
                    requestAnimationFrame(() => nameField.current?.focus());
                  }}
                >
                  Done
                </Button>
              </div>
            ) : (
              <form
                className="space-y-1.5 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void create();
                }}
              >
                <label htmlFor="scalar-key-name" className="text-sm font-medium">
                  Key name
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="scalar-key-name"
                    ref={nameField}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Sales research"
                    maxLength={80}
                    required
                    autoComplete="off"
                    disabled={disabled}
                    className="min-w-0 grow basis-40"
                  />
                  <Button type="submit" disabled={disabled || !name.trim()} size="sm" aria-busy={busy}>
                    Create key
                  </Button>
                </div>
              </form>
            ))}
          {notice && (
            <div className="break-words px-3 py-2">
              <Note tone={notice.tone}>{notice.text}</Note>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-fg-tertiary">
            <span>{active.length ? `${active.length} active` : "No active keys"}</span>
            {revoked > 0 && (
              <Button variant="ghost" size="sm" aria-expanded={history} onClick={() => setHistory(!history)}>
                {history ? "Hide revoked" : `Show revoked (${revoked})`}
              </Button>
            )}
          </div>
          {(history ? keys : active).map((key) => (
            <div key={key.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="flex min-w-0 flex-[1_1_12rem] items-center gap-2">
                {key.revokedAt || !admin ? (
                  <AgentFace
                    seed={key.id}
                    color={key.orbColor}
                    size={20}
                    state={key.revokedAt ? "offline" : undefined}
                  />
                ) : (
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={disabled}
                        aria-label={`Change color for ${key.name}`}
                      >
                        <AgentFace seed={key.id} color={key.orbColor} size={20} />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-auto max-w-[calc(100vw-2rem)] space-y-2">
                      <fieldset disabled={busy} aria-busy={busy}>
                        <AgentColorPicker
                          seed={key.id}
                          value={key.orbColor}
                          size={24}
                          onChange={(v) => void recolour(key, v)}
                        />
                      </fieldset>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!key.orbColor || disabled}
                        onClick={() => void recolour(key, null)}
                      >
                        Reset color
                      </Button>
                    </PopoverContent>
                  </Popover>
                )}
                <div className="min-w-0">
                  <div className="break-words text-sm font-medium [overflow-wrap:anywhere]">{key.name}</div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-tertiary">
                    <code>
                      {key.prefix}...{key.last4}
                    </code>
                    <span title={new Date(key.createdAt).toLocaleString()}>Created {ago(key.createdAt)}</span>
                    <span title={key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : undefined}>
                      {key.lastUsedAt ? `Used ${ago(key.lastUsedAt)}` : "Never used"}
                    </span>
                  </div>
                </div>
              </div>
              {key.revokedAt ? (
                <Badge variant="secondary">Revoked</Badge>
              ) : (
                admin && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => setSelected(key)}
                    aria-label={`Revoke ${key.name}`}
                  >
                    Revoke
                  </Button>
                )
              )}
            </div>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(selected)}
        onOpenChange={(v) => {
          if (!v) setSelected(null);
        }}
        title="Revoke this key?"
        destructive
        description={
          <span className="[overflow-wrap:anywhere]">
            Agents using {selected?.name} ({selected?.prefix}...{selected?.last4}) will lose access. Active
            tasks will be held for review. An external action already sent may still finish.
          </span>
        }
        confirmLabel="Revoke key"
        onConfirm={revoke}
      />
    </Section>
  );
}
