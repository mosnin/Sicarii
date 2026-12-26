"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Copy } from "@/components/jiggicons";
import { Button } from "@/components/ui/button";
import { SlidingTabs } from "@/components/ui/sliding-tabs";
import { playIconSound } from "@/lib/sounds";
import type { Skill } from "@/lib/skills";
import { Instructions } from "./instructions";

async function verified(skill: Skill, signal: AbortSignal) {
  const response = await fetch(skill.url, { signal, credentials: "omit", redirect: "error" });
  if (!response.ok) throw new Error("Unavailable guide");
  const bytes = await response.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
  if ("sha256:" + digest !== skill.digest) throw new Error("Outdated guide");
  return new TextDecoder().decode(bytes);
}

export function GuideReader({ skill, back }: { skill: Skill; back?: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<"guide" | "file">("guide");
  const [raw, setRaw] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [copy, setCopy] = useState<"ready" | "copied" | "blocked">("ready");
  const mobile = Boolean(back);
  useEffect(() => {
    if (mobile) title.current?.focus();
  }, [mobile]);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    verified(skill, signal)
      .then((text) => {
        if (!signal.aborted) setRaw(text);
      })
      .catch(() => {
        if (!signal.aborted) setRaw("");
      });
    return () => controller.abort();
  }, [skill, attempt]);
  useEffect(() => {
    if (copy !== "copied") return;
    const timer = window.setTimeout(() => setCopy("ready"), 2200);
    return () => window.clearTimeout(timer);
  }, [copy]);
  async function copyFile() {
    if (!raw) return;
    try {
      await navigator.clipboard.writeText(raw);
      setCopy("copied");
      playIconSound(Copy);
    } catch {
      setView("file");
      setCopy("blocked");
    }
  }
  function download() {
    if (!raw) return;
    const url = URL.createObjectURL(new Blob([raw], { type: "text/markdown;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = skill.slug + ".md";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    playIconSound(Download);
  }
  return (
    <article aria-labelledby="guide-heading" className="min-w-0">
      <div className="space-y-3 border-b border-border bg-card px-3 py-3 sm:px-5 sm:py-4">
        {back && (
          <Button size="sm" variant="outline" onClick={back}>
            Back to skills
          </Button>
        )}
        <div>
          <h2
            id="guide-heading"
            ref={title}
            tabIndex={-1}
            className="text-base font-semibold focus:outline-none"
          >
            {skill.name}
          </h2>
          <p className="mt-1 break-words font-mono text-xs text-muted-foreground">{skill.slug}</p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SlidingTabs
            label="Guide format"
            value={view}
            onChange={(v) => {
              setView(v);
              setCopy("ready");
            }}
            options={[
              { value: "guide", label: "Guide" },
              { value: "file", label: "Markdown" },
            ]}
          />
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={!raw} onClick={download}>
              <Download animate="none" className="size-4" /> Download
            </Button>
            <Button size="sm" onClick={copyFile} disabled={!raw}>
              <span aria-live="polite">{copy === "copied" ? "Copied" : "Copy skill"}</span>
            </Button>
          </div>
        </div>
        {copy === "blocked" && (
          <p role="status" className="text-sm text-fg-secondary">
            Clipboard unavailable. Select the Markdown below or download the file.
          </p>
        )}
      </div>
      <div className="px-3 py-4 sm:p-5">
        {raw === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading skill...
          </p>
        ) : !raw ? (
          <div role="alert" className="space-y-3 text-sm">
            <p>Could not verify this skill. Retry or refresh for the latest version.</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setRaw(null);
                setAttempt((n) => n + 1);
              }}
            >
              Retry
            </Button>
          </div>
        ) : view === "guide" ? (
          <Instructions raw={raw} />
        ) : (
          <pre
            tabIndex={0}
            aria-label="Skill Markdown"
            className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed [overflow-wrap:anywhere]"
          >
            {raw}
          </pre>
        )}
      </div>
    </article>
  );
}
