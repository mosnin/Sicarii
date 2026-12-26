// Shared, client-safe helpers for the outbound screens (Outbox, Conversations,
// Campaigns, the sending bar): one fetch wrapper, date and label formatting,
// and the intent tags. No server imports here.

import { workspaceFetch } from "@/lib/workspace-fetch";
import type { BadgeProps } from "@/components/ui/badge";

export type BadgeVariant = NonNullable<BadgeProps["variant"]>;

export interface ApiResult<T> {
  ok: boolean;
  data: T | null;
  error: string | null;
}

/** JSON in, JSON out, with the route's own error sentence when it refuses. */
export async function api<T = unknown>(path: string, init?: { method?: string; body?: unknown }): Promise<ApiResult<T>> {
  try {
    const res = await workspaceFetch(path, {
      method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
      headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok) return { ok: false, data: null, error: json?.error ?? `Request failed (${res.status})` };
    return { ok: true, data: json, error: null };
  } catch {
    return { ok: false, data: null, error: "Can't reach Scalar. Check your connection and try again." };
  }
}

const DATE_TIME = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const DATE_ONLY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/** "Dec 9, 2:05 PM". Render inside an element with suppressHydrationWarning (server and browser zones differ). */
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : DATE_TIME.format(d);
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : DATE_ONLY.format(d);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

export const KIND_LABEL: Record<string, string> = {
  COLD: "First email",
  FOLLOW_UP: "Follow-up",
  BREAKUP: "Last note",
  REPLY: "Reply",
  LEAD_ANSWER: "Lead answer",
  MANUAL: "Manual",
};

export interface HoldReason {
  code: string;
  message: string;
}

/** holdReasons is JSON on the row: keep only well-formed { code, message } items. */
export function holdReasonList(raw: unknown): HoldReason[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is HoldReason => !!r && typeof r === "object" && typeof (r as HoldReason).message === "string")
    .map((r) => ({ code: String(r.code ?? ""), message: r.message }));
}

const INTENTS: Record<string, { label: string; variant: BadgeVariant }> = {
  accepted_offer: { label: "Booked", variant: "success" },
  interested: { label: "Interested", variant: "success" },
  question: { label: "Question", variant: "primary" },
  objection: { label: "Objection", variant: "warning" },
  not_interested: { label: "Not interested", variant: "secondary" },
  wrong_person: { label: "Wrong person", variant: "secondary" },
  ooo: { label: "Out of office", variant: "secondary" },
  auto_reply: { label: "Auto reply", variant: "secondary" },
  escalate: { label: "Escalate", variant: "destructive" },
  unsubscribe: { label: "Opted out", variant: "destructive" },
  bounce: { label: "Bounced", variant: "destructive" },
  form_lead: { label: "Form lead", variant: "primary" },
  other: { label: "Other", variant: "outline" },
};

export function intentMeta(intent: string | null | undefined): { label: string; variant: BadgeVariant } | null {
  if (!intent) return null;
  return INTENTS[intent] ?? { label: intent.replace(/_/g, " "), variant: "outline" };
}

export function contactName(c: { name: string | null; email: string | null } | null | undefined, fallback = "Unknown sender"): string {
  return c?.name || c?.email || fallback;
}
