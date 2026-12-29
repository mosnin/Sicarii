"use client";

import { useState } from "react";
import { workspaceFetch } from "@/lib/workspace-fetch";
import { Book } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import ui from "@/components/sales/setup.module.css";

export function ProductContextEditor({ initial, admin }: { initial: string; admin: boolean }) {
  const [saved, setSaved] = useState(initial);
  const [value, write] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, fail] = useState("");
  const [confirmed, show] = useState(false);
  return (
    <form
      className={ui.stack}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!admin || busy || saved === value) return;
        setBusy(true);
        fail("");
        try {
          const res = await workspaceFetch("/api/settings", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ productContext: value, expectedProductContext: saved }),
          });
          const data = await res.json();
          if (!res.ok || data?.productContext !== value)
            throw new Error(data?.error ?? "Check the saved notes before trying again.");
          setSaved(value);
          show(true);
          playIconSound(Book);
        } catch (e) {
          fail((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className={ui.field}>
        Product notes
        <Textarea
          readOnly={!admin}
          disabled={busy}
          rows={15}
          maxLength={20000}
          value={value}
          onChange={(e) => {
            write(e.currentTarget.value);
            show(false);
            fail("");
          }}
        />
      </label>
      <div className={ui.row}>
        <div className={ui.tools}>
          {admin ? (
            <Button size="sm" disabled={busy || value === saved}>
              {busy ? "Saving..." : "Save notes"}
            </Button>
          ) : (
            <span className={ui.meta}>Read only</span>
          )}
          {confirmed && <span role="status">Notes saved</span>}
        </div>
        <small>{value.length.toLocaleString()} / 20,000</small>
      </div>
      {problem && (
        <p className={ui.error} role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}
