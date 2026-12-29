"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api, CopyField, ConfirmDialog, Note } from "@/components/settings/kit";

type VoiceStatus = { enabled: boolean; connected: boolean; secret: string | null };

// Keep the inbound secret out of the server-rendered page. Fetch it only for
// a human who asks for it. Changing the provider resets this entire form.
export function VoiceSettingsForm({
  initialEnabled,
  connected,
  webhookBase,
}: {
  initialEnabled: boolean;
  connected: boolean;
  webhookBase: string;
}) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [show, setShow] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function request(op: "show" | "rotate" | "toggle") {
    if (busy || !connected) return;
    setBusy(true);
    setError("");
    setNotice("");
    const res = await api<VoiceStatus>(
      "/api/settings/voice",
      op === "show"
        ? {}
        : {
            method: "PATCH",
            json: op === "rotate" ? { rotate: true } : { enabled: !enabled },
          },
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return res.error;
    }
    const active = res.data.enabled && res.data.connected;
    setEnabled(active);
    setShow(active && op !== "toggle" ? res.data.secret : null);
    if (op === "toggle")
      setNotice(
        active ? "Voice enabled. Add the private link to your AgentPhone number." : "Voice disabled.",
      );
    if (op === "rotate") setNotice("Link replaced. Update the inbound webhook in AgentPhone.");
    if (op === "show" && !active) setNotice("The provider settings changed. Reload before continuing.");
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm">
          {connected ? "Allow inbound voice access" : "Save an AgentPhone key to enable voice."}
        </p>
        <Switch
          checked={enabled}
          onCheckedChange={() => void request("toggle")}
          aria-label="Voice-native CRM"
          disabled={!connected || busy}
          aria-busy={busy}
        />
      </div>
      {enabled && (
        <>
          <p className="text-xs leading-relaxed text-fg-secondary">
            Only share this link with your AgentPhone number. Anyone with it can request CRM information.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => (show ? setShow(null) : void request("show"))}
            >
              {show ? "Hide link" : "Show link"}
            </Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setOpen(true)}>
              Replace link
            </Button>
          </div>
          {show && <CopyField value={webhookBase + "?key=" + show} label="voice webhook URL" />}
        </>
      )}
      {error && !open && <Note tone="error">{error}</Note>}
      {notice && <Note tone="ok">{notice}</Note>}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Replace the voice link?"
        description="The current webhook will stop working immediately. You will need to update the number in AgentPhone."
        confirmLabel="Replace"
        destructive
        onConfirm={() => request("rotate")}
      />
    </div>
  );
}
