"use client";

import { useEffect, useRef, useState } from "react";
import { useWorkspaceMarker } from "@/components/dashboard/account-controls";
import { useLiveVersion } from "@/components/dashboard/use-live-version";
import { ApiError, readWithBackoff } from "@/lib/sales/records/refresh";
import { workspaceFetch } from "@/lib/workspace-fetch";

type Path = "/api/knowledge" | "/api/ai-sdr" | "/api/knowledge/verify-claims";
export async function setupRequest<T>(path: string, marker: string | null | undefined, options: RequestInit) {
  if (!marker) throw new ApiError("Reload to confirm the active workspace.", 428);
  const response = await workspaceFetch(path, {
    cache: "no-store",
    ...options,
    headers: { "x-scalar-view": marker, ...(options.body ? { "Content-Type": "application/json" } : {}) },
  });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json)
    throw new ApiError(
      json?.error ?? "The request failed. Check your connection and try again.",
      response.status,
      Number(response.headers.get("Retry-After") ?? json?.retryAfter),
    );
  return json as T;
}

// Use a fresh read for each event burst and cancel an obsolete read as soon
// as the filter or workspace changes. Never retry a mutation automatically.
export function useSetupData<T>(path: Path, query: string, stream: boolean) {
  const marker = useWorkspaceMarker();
  const { version, refresh } = useLiveVersion(stream, 6000);
  const url = query ? path + "?" + query : path;
  const [snapshot, store] = useState<{ marker: typeof marker; url: string; value: T }>();
  const [problem, fail] = useState("");
  const [busy, setBusy] = useState(false);
  // Optional search filters and unsaved selections belong to the mounted
  // editor only. Read on refresh so edits never cause a request per key.
  const filters = useRef(new URLSearchParams());
  const lock = useRef(false);
  const pending = useRef<{ body: string; key: string } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      try {
        const request = async () => {
          const params = String(filters.current);
          const endpoint = params ? url + (query ? "&" : "?") + params : url;
          return setupRequest<T>(endpoint, marker, { signal: abort.signal });
        };
        const value = await readWithBackoff(request, abort.signal, (seconds) =>
          fail("Refreshing in " + seconds + " seconds."),
        );
        if (!abort.signal.aborted) {
          store({ url, marker, value });
          fail("");
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        if (error instanceof ApiError && [401, 403, 404, 428].includes(error.status)) store(undefined);
        fail(error instanceof ApiError ? error.message : "Could not refresh. Check your connection.");
      }
    }
    void load();
    return () => abort.abort();
  }, [url, marker, version, query]);
  async function change<R>(input: Record<string, unknown>, method: "PATCH" | "POST" = "PATCH"): Promise<R> {
    if (lock.current) throw new Error("A change is already in progress.");
    const body = JSON.stringify({ input, method, marker });
    if (pending.current?.body !== body) pending.current = { body, key: crypto.randomUUID() };
    lock.current = true;
    setBusy(true);
    try {
      const result = await setupRequest<R>(path, marker, {
        method,
        body: JSON.stringify({ ...input, key: pending.current.key }),
      });
      pending.current = null;
      refresh();
      return result;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) refresh();
      throw e instanceof ApiError
        ? e
        : new Error("The outcome is unknown. Retry the same change to check it.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const data = snapshot?.marker === marker && snapshot?.url === url ? snapshot.value : null;
  return { data, problem, busy, change, refresh, marker, filters };
}

export function shortDate(stamp: string) {
  return new Date(stamp).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
