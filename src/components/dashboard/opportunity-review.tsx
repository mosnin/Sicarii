"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Review = {
  revision: number; decision: string; responseId: string | null; evidence: string | null;
  objection: string | null; nextStep: string | null; dueAt: string | null; fit: boolean;
};
type Options = {
  current: Review | null;
  messages: { ref: string; excerpt: string; at: string; intent: string }[];
  responses: { id: string; reference: string; occurredAt: string }[];
  recurring: { category: string; buyers: number }[];
};
const field = "h-8 w-full rounded-[4px] border border-border bg-background px-2 text-sm focus:border-primary";

export function OpportunityReview({ entryId }: { entryId: string }) {
  const [data, setData] = useState<Options | null>(null);
  const [status, setStatus] = useState("");
  const [decision, setDecision] = useState("pending");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const url = "/api/opportunities/" + encodeURIComponent(entryId) + "/review";

  async function load() {
    setOpen(true);
    setBusy(true);
    setStatus("");
    setData(null);
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const info: Options = await res.json();
      setData(info);
      setDecision(info.current?.decision ?? "pending");
    } catch { setStatus("Could not load this review. Please retry."); }
    finally { setBusy(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || busy) return;
    const form = new FormData(event.currentTarget);
    const qualified = decision === "qualified";
    const request = {
      expectedRevision: data.current?.revision ?? 0, decision, fit: form.has("fit"),
      evidence: form.get("evidence") || undefined, objection: form.get("objection") || undefined,
      responseId: data.current?.responseId || form.get("receipt") || undefined,
      ...(qualified ? {
        agreed: form.has("agreed"), nextStep: form.get("step"),
        dueAt: new Date(String(form.get("dueAt"))).toISOString(),
      } : {}),
    };
    setBusy(true);
    setStatus("");
    try {
      const res = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
      });
      const result = await res.json();
      if (!res.ok) { setStatus(result.error || "Review refused. Refresh before retrying."); return; }
      setData(null);
      setOpen(false);
      setStatus("Saved " + result.decision + " · revision " + result.revision);
    } catch { setStatus("Save unconfirmed. Refresh before retrying."); }
    finally { setBusy(false); }
  }

  const current = data?.current;
  return (
    <div className="mt-2 border-t border-border pt-2" draggable={false} onDragStart={e => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-1">
        <Button disabled={busy} type="button" size="sm" variant="outline" onClick={load}>
          {busy ? "Working…" : open ? "Refresh" : "Review opportunity"}
        </Button>
        {open && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Close</Button>}
      </div>
      {status && <p role="status" className="mt-1 text-xs text-fg-secondary">{status}</p>}
      {open && data && <form onSubmit={save} className="mt-2 grid min-w-0 gap-2 text-xs">
        {current && <p>Revision {current.revision} · {current.decision}
          {current.nextStep && current.dueAt ? " · " + current.nextStep + " " + new Date(current.dueAt).toLocaleString() : ""}</p>}
        {data.recurring.map(r => <p key={r.category} className="rounded-[4px] bg-surface-2 p-2">
          Review {r.category} · {r.buyers} buyers raised this objection across the workspace.
        </p>)}
        <label>Decision
          <select className={field} value={decision} onChange={e => setDecision(e.target.value)}>
            <option value="pending">Pending</option><option value="qualified">Qualified</option>
            <option value="disqualified">Disqualified</option>
          </select>
        </label>
        <label>Campaign response
          <select className={field} name="receipt" defaultValue={current?.responseId ?? ""} disabled={!!current?.responseId}>
            <option value="">No attribution</option>
            {current?.responseId && !data.responses.some(r => r.id === current.responseId) &&
              <option value={current.responseId}>Previously linked response</option>}
            {data.responses.map(r => <option key={r.id} value={r.id}>
              {new Date(r.occurredAt).toLocaleString()} · {r.reference.slice(0, 8)}
            </option>)}
          </select>
        </label>
        <label>Buyer evidence
          <select name="evidence" className={field} required={decision === "qualified"} defaultValue={current?.evidence ?? ""}>
            <option value="">Choose a message</option>
            {data.messages.map(m => <option key={m.ref} value={m.ref}
              disabled={["opt_out", "automated"].includes(m.intent) || (decision === "qualified" && m.intent === "declined")}>
              {new Date(m.at).toLocaleDateString()} · {m.excerpt}
            </option>)}
          </select>
        </label>
        <label>Objection
          <select className={field} name="objection" defaultValue={current?.objection ?? ""}>
            <option value="">None recorded</option>
            {["Price", "Timing", "Trust", "Product", "Authority", "Other"].map(o =>
              <option key={o} value={o.toLowerCase()}>{o}</option>)}
          </select>
        </label>
        <label><input type="checkbox" name="fit" required={decision === "qualified"} defaultChecked={current?.fit} /> Buyer fits the offer</label>
        {decision === "qualified" && <>
          <label>Next step
            <select name="step" className={field} required defaultValue={current?.nextStep ?? ""}>
              <option value="">Choose a step</option>
              {["Demo", "Proposal", "Trial", "Meeting", "Contract"].map(step =>
                <option key={step} value={step.toLowerCase()}>{step}</option>)}
            </select>
          </label>
          <label>Due in local time<Input name="dueAt" type="datetime-local" required /></label>
          <label><input type="checkbox" name="agreed" required /> The buyer agreed to this step</label>
        </>}
        <p className="text-fg-tertiary">This review never sends a message. A linked response stays with this deal.</p>
        <Button type="submit" size="sm" disabled={busy}>Save review</Button>
      </form>}
    </div>
  );
}
