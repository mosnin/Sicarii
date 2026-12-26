"use client";

/**
 * Small pieces shared by the Inbound sections (leads, texts, mentions,
 * social): a JSON fetch that throws the route's own error message, a short
 * relative time, the native select skin, and the panel frame.
 */

import { workspaceFetch } from "@/lib/workspace-fetch";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const selectClass =
  "h-8 rounded-lg border border-input bg-background px-2.5 text-sm text-foreground hover:border-border-strong focus:border-primary focus:outline-none focus:ring-[3px] focus:ring-primary/15 disabled:opacity-50";

/** fetch + JSON, throwing the server's error text so the UI can show it as is. */
export async function api<T = unknown>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await workspaceFetch(url, {
    ...rest,
    headers: json !== undefined ? { "Content-Type": "application/json", ...(rest.headers ?? {}) } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    if (res.status === 429) throw new Error("Too many requests. Wait a moment and try again.");
    throw new Error(data.error ?? "Something went wrong. Try again.");
  }
  return data as T;
}

export function timeAgo(value: string | Date | null | undefined): string {
  if (!value) return "";
  const t = new Date(value).getTime();
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function Panel({
  title,
  meta,
  children,
  className,
}: {
  title: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-2xl border border-border bg-background", className)}>
      <header className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        {meta ? <div className="flex flex-wrap items-center gap-2">{meta}</div> : null}
      </header>
      {children}
    </section>
  );
}

export function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-tag-red">
      {message}
    </p>
  );
}

/** Filter chips: a row of toggle buttons. */
export function FilterChips<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number }[];
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-sm transition-colors focus-visible:border-primary focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-primary/15",
            o.value === value
              ? "border-border-strong bg-pressed font-medium text-foreground"
              : "border-border text-fg-secondary hover:bg-hover",
          )}
        >
          {o.label}
          {o.count !== undefined ? <span className="tabular-nums text-fg-light">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs font-medium text-fg-secondary">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-fg-tertiary">{hint}</span> : null}
    </label>
  );
}
