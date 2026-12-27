"use client";

import { useEffect, useState } from "react";
import { workspaceFetch } from "@/lib/workspace-fetch";
import { ApiError, readWithBackoff } from "@/lib/sales/records/refresh";
import type { Choices } from "@/lib/sales/outcomes/choices";

export type Context = {
  marker: string;
  stream: boolean;
  campaigns: Choices;
  mailboxes: Choices;
  campaign: string;
  mailbox: string;
  today: string;
};
type Read<T> = { key: string; version: string; value?: T; error?: string; retry?: number };
export function useReport<T>(marker: string, version: string, path: string | null, body?: object) {
  const encoded = body ? JSON.stringify(body) : undefined;
  const key = JSON.stringify([marker, path, encoded]);
  const [result, set] = useState<Read<T>>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const { signal } = controller;
    const route = path;
    async function request(): Promise<T> {
      const response = await workspaceFetch(route, {
        signal,
        cache: "no-store",
        method: encoded ? "POST" : "GET",
        headers: { "x-scalar-view": marker, ...(encoded && { "Content-Type": "application/json" }) },
        body: encoded,
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json)
        throw new ApiError(
          json?.error ?? "The report could not load. Refresh and try again.",
          response.status,
          Number(response.headers.get("Retry-After") ?? json?.retryAfter),
        );
      return json;
    }
    // All three routes are read-only. Cancel pending retries when the
    // operator changes a selection, a workspace or the underlying report.
    const timer = setTimeout(
      () => {
        void readWithBackoff(request, signal, (retry) => set({ key, version, retry }))
          .then((value) => {
            if (!signal.aborted) set({ key, version, value });
          })
          .catch((e) => {
            if (!signal.aborted)
              set({
                key,
                version,
                error: e instanceof ApiError ? e.message : "The connection failed. Refresh this report.",
              });
          });
      },
      path.endsWith("/options") ? 320 : 120,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, version, path, marker, encoded]);
  const match = result?.key === key ? result : undefined;
  return {
    value: match?.value,
    error: match?.version === version ? match.error : undefined,
    wait: match?.version === version ? match.retry : undefined,
    busy: !!path && (match?.version !== version || !!match?.retry),
  };
}

export function numberLink(outcomes: boolean, campaign?: string, mailbox?: string) {
  const q = new URLSearchParams();
  if (outcomes) q.set("view", "outcomes");
  if (campaign) q.set("campaign", campaign);
  if (mailbox) q.set("mailbox", mailbox);
  return q.size ? "/numbers?" + q : "/numbers";
}
