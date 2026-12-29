"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Delete } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Button } from "@/components/ui/button";
import { CONTACT_STATUSES, statusLabel } from "@/lib/contact-status";

export function ContactActions({
  contactId,
  currentStatus,
}: {
  contactId: string;
  currentStatus: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState(currentStatus);
  const [busy, setBusy] = useState(false);

  async function updateStatus(next: string) {
    setStatus(next);
    setBusy(true);
    try {
      await workspaceFetch(`/api/contacts/${contactId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm("Delete this contact? This cannot be undone.")) return;
    playIconSound(Delete);
    setBusy(true);
    try {
      const res = await workspaceFetch(`/api/contacts/${contactId}`, {
        method: "DELETE",
      });
      if (res.ok) router.push("/crm");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      <select
        value={status}
        disabled={busy}
        onChange={(e) => updateStatus(e.target.value)}
        className="h-8 rounded-[4px] border border-input bg-background px-2.5 text-sm text-foreground hover:border-primary/40 focus:border-primary focus:outline-none focus:ring-3 focus:ring-primary/15 disabled:opacity-50"
      >
        {CONTACT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {statusLabel(s)}
          </option>
        ))}
      </select>
      <Button
        variant="outline"
        size="icon"
        onClick={remove}
        disabled={busy}
        aria-label="Delete contact"
      >
        <Delete className="size-4" />
      </Button>
    </div>
  );
}
