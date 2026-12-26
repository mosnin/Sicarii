"use client";

import { useEffect, useState } from "react";
import { useWorkspaceMarker } from "./account-controls";

export function useSalesRead<T>(query: string, version: string) {
  const marker = useWorkspaceMarker();
  const [snapshot, setSnapshot] = useState<{ query: string; marker?: string | null; row: T }>();
  const [problem, fail] = useState("");
  const [retry, bump] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    async function read() {
      try {
        const r = await fetch("/api/sales?" + query, {
          cache: "no-store",
          signal: abort.signal,
          headers: marker ? { "x-scalar-view": marker } : {},
        });
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? "Could not load current work.");
        if (!abort.signal.aborted) {
          setSnapshot({ query, marker, row: body });
          fail("");
        }
      } catch (e) {
        if (!abort.signal.aborted) {
          fail((e as Error).message);
          setSnapshot(undefined);
        }
      }
    }
    void read();
    return () => abort.abort();
  }, [query, version, marker, retry]);
  const row = snapshot?.query === query && snapshot.marker === marker ? snapshot.row : null;
  return { row, problem, refresh: () => bump((n) => n + 1) };
}
