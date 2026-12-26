"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VoiceSettingsForm } from "@/components/dashboard/voice-settings-form";
import { api, ConfirmDialog, Note, Section } from "./kit";

type Provider = "AgentPhone" | "AgentMail";
type Saved = { agentMailConnected: boolean; agentPhoneKeyLast4: string | null };

function ProviderKey({
  provider,
  connected,
  last4,
  onSaved,
}: {
  provider: Provider;
  connected: boolean;
  last4?: string | null;
  onSaved: (v: Saved) => void;
}) {
  const phone = provider === "AgentPhone";
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(!connected);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [succeeded, setSucceeded] = useState("");
  const [change, setChange] = useState<"Replace" | "Disconnect" | null>(null);
  const action = phone
    ? "This turns off voice and invalidates the old voice link."
    : "Linked inboxes will pause. Verify them before resuming. Existing messages stay in the workspace.";
  async function save(next: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setSucceeded("");
    const result = await api<Saved>("/api/settings", {
      method: "PATCH",
      json: phone ? { agentPhoneApiKey: next } : { agentMailApiKey: next },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return result.error;
    }
    setValue("");
    onSaved(result.data);
    setEditing(!next);
    setSucceeded(next ? provider + " key saved." : provider + " disconnected.");
  }
  function edit(next: boolean) {
    setValue("");
    setError("");
    setSucceeded("");
    setEditing(next);
  }
  const caption = provider + " API key";
  return (
    <Section
      title={provider}
      description={
        phone
          ? "Call contacts and sync call activity to the CRM."
          : "Sync incoming mail and answer verified requests. Use an eligible sender for campaigns."
      }
    >
      <div className="space-y-2">
        {editing ? (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!value.trim() || busy) return;
              if (connected) setChange("Replace");
              else void save(value.trim());
            }}
          >
            <Input
              type="password"
              aria-label={caption}
              placeholder={caption}
              autoComplete="off"
              autoCapitalize="none"
              required
              value={value}
              maxLength={300}
              onChange={(e) => setValue(e.target.value)}
              spellCheck={false}
              className="min-w-0 grow basis-48"
              disabled={busy}
            />
            <div className="flex gap-1">
              <Button
                size="sm"
                type="submit"
                aria-label={"Save " + provider + " key"}
                disabled={!value.trim() || busy}
              >
                {busy ? "Saving..." : "Save key"}
              </Button>
              {connected && (
                <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => edit(false)}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              Key saved {last4 && <code className="text-xs text-fg-tertiary">••••{last4}</code>}
            </p>
            <div className="flex flex-wrap gap-1">
              <Button
                size="sm"
                variant="outline"
                aria-label={"Replace " + provider + " key"}
                onClick={() => edit(true)}
              >
                Replace
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={"Disconnect " + provider}
                onClick={() => setChange("Disconnect")}
              >
                Disconnect
              </Button>
            </div>
          </div>
        )}
        {error && !change && <Note tone="error">{error}</Note>}
        {succeeded && <Note tone="ok">{succeeded}</Note>}
      </div>
      <ConfirmDialog
        open={Boolean(change)}
        onOpenChange={(v) => {
          if (!v) setChange(null);
        }}
        title={change === "Disconnect" ? "Disconnect " + provider + "?" : "Replace the " + provider + " key?"}
        description={"The previous key will stop working in Scalar. " + action}
        confirmLabel={change || "Save"}
        destructive
        onConfirm={() => save(change === "Disconnect" ? "" : value.trim())}
      />
    </Section>
  );
}

export function ProviderConnections({
  mail,
  phone,
  voice,
  webhookBase,
}: {
  mail: boolean;
  phone: string | null;
  voice: boolean;
  webhookBase: string;
}) {
  const [hasMail, setMail] = useState(mail);
  const [last4, setLast4] = useState(phone);
  const [revision, setRevision] = useState(0);
  return (
    <>
      <ProviderKey provider="AgentMail" connected={hasMail} onSaved={(r) => setMail(r.agentMailConnected)} />
      <ProviderKey
        provider="AgentPhone"
        connected={Boolean(last4)}
        last4={last4}
        onSaved={(r) => {
          setLast4(r.agentPhoneKeyLast4);
          setRevision((n) => n + 1);
        }}
      />
      <Section title="Voice" description="Ask about contacts, deals and recent activity by phone.">
        <VoiceSettingsForm
          key={revision}
          initialEnabled={revision === 0 && Boolean(last4) && voice}
          connected={Boolean(last4)}
          webhookBase={webhookBase}
        />
      </Section>
    </>
  );
}
