"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Checkmark, Delete, SpinnerArc } from "@/components/jiggicons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { shakeError, type Controller } from "@/lib/transitions";

// Where Scalar POSTs results when a scheduled task (intent monitor / research)
// completes, so an external agent (e.g. openclaw, Hermes) can be woken up.
export function TaskWebhookForm({ initialUrl }: { initialUrl: string | null }) {
  const [url, setUrl] = useState(initialUrl ?? "");
  const [status, setStatus] = useState<"idle" | "saving" | "done" | "error">("idle");
  const [err, setErr] = useState<string | null>(null);
  // A URL the server refuses shakes the field once and keeps it marked until
  // the person edits it (Transitions.dev error shake).
  const fieldRef = useRef<HTMLDivElement>(null);
  const shake = useRef<Controller | null>(null);
  useEffect(() => () => shake.current?.destroy(), []);

  function refuse(message: string) {
    setErr(message);
    setStatus("error");
    if (!fieldRef.current) return;
    shake.current?.destroy();
    shake.current = shakeError(fieldRef.current, { hold: Infinity });
  }

  async function save(next: string) {
    setStatus("saving");
    setErr(null);
    try {
      const res = await workspaceFetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskWebhookUrl: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        refuse(data?.error ?? "Couldn't save.");
        return;
      }
      setUrl(data.taskWebhookUrl ?? "");
      setStatus("done");
      setTimeout(() => setStatus("idle"), 1800);
    } catch {
      setErr("Network error.");
      setStatus("error");
    }
  }

  const valid = url.trim() === "" || /^https?:\/\/.+/i.test(url.trim());

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row">
        <div ref={fieldRef} className="t-input-wrap flex-1">
          <Input
            type="url"
            value={url}
            placeholder="https://your-agent.example.com/webhook"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && valid && save(url.trim())}
            className="t-input font-mono"
          />
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => save(url.trim())} disabled={!valid || status === "saving"}>
            {status === "saving" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
            Save
          </Button>
          {url.trim() && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => save("")}
              className="hover:text-destructive"
              aria-label="Clear webhook"
            >
              <Delete className="size-4" />
            </Button>
          )}
        </div>
      </div>

      {!valid && <p className="text-xs text-destructive">Enter a valid https URL.</p>}

      <AnimatePresence>
        {status === "done" && (
          <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex items-center gap-1 text-xs font-medium text-success">
            <Checkmark animate="none" className="size-4" /> Saved
          </motion.p>
        )}
        {status === "error" && err && (
          <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="text-xs font-medium text-destructive">
            {err}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
