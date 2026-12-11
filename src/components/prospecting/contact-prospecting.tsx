"use client";

// Prospecting on the contact page: the email's status as a tag with Verify,
// Guess email when there is no address, and the cold email compliance line
// (guidance, not legal advice).

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Note, api } from "@/components/settings/kit";

const STATUS: Record<string, { label: string; variant: "success" | "warning" | "secondary" | "destructive" | "outline" }> = {
  verified: { label: "Verified", variant: "success" },
  risky: { label: "Risky", variant: "warning" },
  guess: { label: "Guess", variant: "secondary" },
  invalid: { label: "Invalid", variant: "destructive" },
  unknown: { label: "Unchecked", variant: "outline" },
};

/** The status tag on its own, for lists and headers. */
export function EmailStatusBadge({ status }: { status: string | null }) {
  const s = STATUS[status ?? "unknown"] ?? STATUS.unknown;
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

export function ContactEmailStatus({
  contactId,
  email,
  emailStatus,
  guess,
  checkedAt,
}: {
  contactId: string;
  email: string | null;
  emailStatus: string | null;
  guess: string | null;
  checkedAt: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<"verify" | "guess" | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "error" | "muted"; text: string } | null>(null);
  const address = email ?? guess;

  async function verify() {
    setBusy("verify");
    setMsg(null);
    const r = await api<{ status: string | null; message?: string; promoted?: boolean; charged: boolean }>("/api/prospecting/verify", { method: "POST", json: { contactId } });
    setBusy(null);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    if (r.data.message) setMsg({ tone: "muted", text: r.data.message });
    else if (r.data.promoted) setMsg({ tone: "ok", text: "The guess is real. It is now this contact's email." });
    else setMsg({ tone: r.data.status === "invalid" ? "error" : "ok", text: `Checked: ${STATUS[r.data.status ?? "unknown"]?.label.toLowerCase() ?? "no answer"}.` });
    router.refresh();
  }

  async function guessEmail() {
    setBusy("guess");
    setMsg(null);
    const r = await api<{ guessed: boolean; address?: string; message?: string }>("/api/prospecting/guess", { method: "POST", json: { contactId } });
    setBusy(null);
    if (!r.ok) return setMsg({ tone: "error", text: r.error });
    setMsg(r.data.guessed ? { tone: "ok", text: `Guessed ${r.data.address}. It is stored as a guess and never sent to until it verifies.` } : { tone: "muted", text: r.data.message ?? "No guess made." });
    router.refresh();
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-20 shrink-0 text-sm text-fg-tertiary">Email status</span>
        {address ? <EmailStatusBadge status={email ? emailStatus : "guess"} /> : <Badge variant="outline">No email</Badge>}
        {guess && !email && <span className="min-w-0 truncate font-mono text-xs text-fg-secondary">{guess}</span>}
        <div className="ml-auto flex gap-1">
          {address && (
            <Button variant="outline" size="sm" onClick={verify} disabled={!!busy} aria-busy={busy === "verify"}>
              {busy === "verify" && <SpinnerArc animate="none" className="size-4 animate-spin" />}
              Verify
            </Button>
          )}
          {!email && !guess && (
            <Button variant="outline" size="sm" onClick={guessEmail} disabled={!!busy} aria-busy={busy === "guess"}>
              {busy === "guess" && <SpinnerArc animate="none" className="size-4 animate-spin" />}
              Guess email
            </Button>
          )}
        </div>
      </div>
      {checkedAt && !msg && <p className="text-xs text-fg-tertiary">Last checked {new Date(checkedAt).toLocaleDateString()}</p>}
      {msg && <Note tone={msg.tone}>{msg.text}</Note>}
    </div>
  );
}

type Verdict = {
  verdict: "ok_to_email" | "consent_needed" | "blocked" | "unknown";
  reason: string;
  disclaimer: string;
  senderCountry: string;
  recipientCountry: string | null;
  checkedAt: string;
};

const VERDICT: Record<Verdict["verdict"], { label: string; variant: "success" | "warning" | "destructive" | "secondary" }> = {
  ok_to_email: { label: "OK to cold email", variant: "success" },
  consent_needed: { label: "Needs consent", variant: "warning" },
  blocked: { label: "Do not email", variant: "destructive" },
  unknown: { label: "Unknown", variant: "secondary" },
};

export function ComplianceLine({ contactId }: { contactId: string }) {
  const [v, setV] = useState<Verdict | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(refresh = false) {
    setBusy(true);
    const r = await api<Verdict>(`/api/prospecting/compliance?contactId=${encodeURIComponent(contactId)}${refresh ? "&refresh=1" : ""}`);
    setBusy(false);
    if (r.ok) {
      setV(r.data);
      setErr(null);
    } else setErr(r.error);
  }

  useEffect(() => {
    // Read the cached verdict once on mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactId]);

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-20 shrink-0 text-sm text-fg-tertiary">Cold email</span>
        {v ? <Badge variant={VERDICT[v.verdict].variant}>{VERDICT[v.verdict].label}</Badge> : busy ? <SpinnerArc animate="none" className="size-4 animate-spin text-fg-tertiary" /> : null}
        {v && (
          <span className="text-xs text-fg-tertiary">
            {v.senderCountry} to {v.recipientCountry ?? "unknown country"}
          </span>
        )}
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => load(true)} disabled={busy}>
          Check again
        </Button>
      </div>
      {err && <Note tone="error">{err}</Note>}
      {v && (
        <p className="text-xs text-fg-secondary">
          {v.reason} <span className="text-fg-tertiary">Guidance, not legal advice.</span>
        </p>
      )}
    </div>
  );
}
