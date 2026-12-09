"use client";

// Shared pieces for the settings sections, the Connect page and the
// prospecting panels: one fetch helper, one load hook, the Twenty settings
// section, label rows, inline loading and error lines, a copy field and a
// confirm dialog (with an optional typed word for the human-only switches).

import { useCallback, useEffect, useRef, useState } from "react";
import { Checkmark, Copy, SpinnerArc } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/* ------------------------------- Fetching ------------------------------- */

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string; status: number };

/** JSON fetch that never throws: the server's `error` text on failure. */
export async function api<T = unknown>(url: string, init?: RequestInit & { json?: unknown }): Promise<ApiResult<T>> {
  try {
    const { json, ...rest } = init ?? {};
    const res = await fetch(url, {
      ...rest,
      headers: json !== undefined ? { "Content-Type": "application/json", ...(rest.headers ?? {}) } : rest.headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
    if (!res.ok) {
      const msg =
        res.status === 429
          ? "Too many requests. Wait a minute and try again."
          : (typeof data?.error === "string" && data.error) || (typeof data?.message === "string" && data.message) || `Request failed (${res.status})`;
      return { ok: false, error: msg, status: res.status };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: "Network error. Check your connection and try again.", status: 0 };
  }
}

/** Load a GET route on mount; `reload` re-runs it, `setData` patches it locally. */
export function useLoad<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(url));
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!url) return;
    const mine = ++seq.current;
    setLoading(true);
    const r = await api<T>(url);
    if (mine !== seq.current) return;
    if (r.ok) {
      setData(r.data);
      setError(null);
    } else {
      setError(r.error);
    }
    setLoading(false);
  }, [url]);

  useEffect(() => {
    // Fetch on mount and whenever the URL changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  return { data, error, loading, reload, setData };
}

/* ------------------------------- Layout -------------------------------- */

/** Twenty settings section: heading, one muted line, a bordered panel. */
export function Section({
  title,
  description,
  action,
  flush = false,
  id,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  flush?: boolean;
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          {description && <p className="mt-1 text-sm text-fg-tertiary">{description}</p>}
        </div>
        {action}
      </div>
      <div className={cn("mt-3 min-w-0 rounded-2xl border border-border bg-card", !flush && "p-3")}>{children}</div>
    </section>
  );
}

/** A label/control row inside a flush panel. Stacks on a phone. */
export function Row({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5 px-3 py-2.5 text-sm sm:flex-row sm:items-start sm:gap-3", className)}>
      <div className="sm:w-48 sm:shrink-0 sm:pt-1.5">
        <p className="text-fg-secondary">{label}</p>
        {hint && <p className="mt-0.5 text-xs text-fg-tertiary">{hint}</p>}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Inline loading line in the panel's geometry. */
export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <p className="flex items-center gap-2 px-3 py-3 text-sm text-fg-tertiary" role="status">
      <SpinnerArc animate="none" className="size-4 animate-spin" />
      {label}
    </p>
  );
}

/** Inline error line with a retry. */
export function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-sm" role="alert">
      <span className="text-destructive">{message}</span>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** One line of feedback under a form: saved, or the server's refusal. */
export function Note({ tone, children }: { tone: "ok" | "error" | "muted"; children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "text-xs font-medium",
        tone === "ok" && "text-success",
        tone === "error" && "text-destructive",
        tone === "muted" && "font-normal text-fg-tertiary",
      )}
    >
      {children}
    </p>
  );
}

/* ------------------------------ Copy field ----------------------------- */

export function CopyField({
  value,
  label,
  multiline = false,
  className,
}: {
  value: string;
  label: string;
  multiline?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      playIconSound(Copy);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  }
  const button = (
    <Button variant="ghost" size="icon-xs" onClick={copy} aria-label={`Copy ${label}`} className="shrink-0">
      {copied ? <Checkmark animate="mount" className="size-4 text-success" /> : <Copy className="size-4" />}
    </Button>
  );
  if (multiline) {
    return (
      <div className={cn("relative min-w-0 rounded-lg border border-border bg-surface", className)}>
        <pre className="max-h-72 overflow-auto p-2.5 pr-9 font-mono text-xs leading-5 text-foreground">{value}</pre>
        <div className="absolute right-1 top-1">{button}</div>
      </div>
    );
  }
  return (
    <div className={cn("flex h-8 min-w-0 items-center gap-2 rounded-lg border border-border bg-surface pl-2.5 pr-0.5", className)}>
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-fg-secondary">{value}</code>
      {button}
    </div>
  );
}

/* ---------------------------- Confirm dialog --------------------------- */

/**
 * A confirm for consequential clicks. With `word`, the person types it first
 * (the autopilot rule). `onConfirm` returns an error string to keep the
 * dialog open with the message, or nothing to close it.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive = false,
  word,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  word?: string;
  onConfirm: () => Promise<string | void> | string | void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ready = !word || typed.trim().toLowerCase() === word;

  function change(next: boolean) {
    if (!next) {
      setTyped("");
      setErr(null);
    }
    onOpenChange(next);
  }

  async function go() {
    if (!ready || busy) return;
    setBusy(true);
    setErr(null);
    const out = await onConfirm();
    setBusy(false);
    if (typeof out === "string" && out) {
      setErr(out);
      return;
    }
    change(false);
  }

  return (
    <Dialog open={open} onOpenChange={(d) => change(d.open)}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {(word || err) && (
          <DialogBody className="space-y-2">
            {word && (
              <label className="block space-y-1.5 text-sm">
                <span className="text-fg-secondary">
                  Type <span className="font-mono text-foreground">{word}</span> to confirm
                </span>
                <Input
                  autoFocus
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && go()}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            )}
            <Note tone="error">{err}</Note>
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => change(false)}>
            Cancel
          </Button>
          <Button variant={destructive ? "destructive" : "default"} onClick={go} disabled={!ready || busy} aria-busy={busy}>
            {busy && <SpinnerArc animate="none" className="size-4 animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------- Formatting ---------------------------- */

/** "just now", "5 min ago", "3 h ago", else a short date. */
export function ago(value: string | Date | null | undefined): string {
  if (!value) return "never";
  const d = typeof value === "string" ? new Date(value) : value;
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (Number.isNaN(s)) return "";
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

/** Trigger a file download for a GET route that returns an attachment. */
export function download(href: string) {
  window.location.href = href;
}
