"use client";
import { useState, useEffect, useRef } from "react";
import { workspaceFetch } from "@/lib/workspace-fetch";
import { ApiError, readWithBackoff } from "@/lib/sales/records/refresh";
import {
  defaultColumns,
  type Kind,
  type Column,
  type Content,
  type CatalogItem,
  type Presentation,
  type Definition,
  type Selector,
  coreLabels,
  coreTypes,
  keyOf,
  selectorOf,
} from "@/lib/sales/records/contract";
import type { records } from "@/lib/sales/records/query";
import type { listViews } from "@/lib/sales/records/views";
import type { Receipt } from "@/lib/sales/records/access";
import { playIconSound } from "@/lib/sounds";
import { Commit } from "@/components/jiggicons";

export type Session = { marker: string; admin: boolean; stream: boolean };
export type Catalog = Map<string, CatalogItem>;
export type Page = Awaited<ReturnType<typeof records>>;
export type View = Awaited<ReturnType<typeof listViews>>["items"][number];
export type Draft = Pick<Content, "definition" | "presentation">;
export type Sort = Definition["sort"];
export const initial = (kind: Kind): Draft => ({
  definition: { schemaVersion: 2, kind },
  presentation: { schemaVersion: 2, columns: defaultColumns(kind), density: "compact" },
});
export const recordLink = (kind: Kind, id: string) =>
  kind === "company" ? "/crm/entity/" + id : "/crm/" + id;
export const viewLink = (kind: Kind, id?: string) =>
  "/crm/views?" + new URLSearchParams({ kind, ...(id && { view: id }) });
export const label = (s: Selector, catalog: Catalog) =>
  s.kind === "core" ? coreLabels[s.field] : (catalog.get(s.fieldId)?.label ?? "Removed field");
export const columnKey = (col: Column) => keyOf(selectorOf(col));
export const typeFor = (s: Selector, catalog: Catalog) =>
  s.kind === "core" ? coreTypes[s.field] : (catalog.get(s.fieldId)?.valueType ?? "TEXT");
export const columnFor = (item: CatalogItem) => ({
  kind: "custom" as const,
  fieldId: item.fieldId,
  definitionRevision: item.revision,
});
export const readable = (err: unknown) =>
  err instanceof Error ? err.message : "Unable to load the CRM. Please retry.";
export const widthKey = (session: Session, k: Kind) => "crm-table:v1:" + session.marker + ":" + k;
export function local(key: string, change?: string) {
  try {
    if (change !== undefined) localStorage.setItem(key, change);
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export async function api<T>(
  s: Session,
  path: string,
  method = "GET",
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const route = method === "GET" && path.startsWith("sales?") ? "/api/" + path : "/api/crm/" + path;
  const response = await workspaceFetch(route, {
    method,
    signal,
    cache: "no-store",
    headers: { "x-scalar-view": s.marker, ...(data !== undefined && { "Content-Type": "application/json" }) },
    ...(data !== undefined && { body: JSON.stringify(data) }),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok)
    throw new ApiError(
      response.status === 429 && json?.retryAfter
        ? "Try again in " + json.retryAfter + " seconds."
        : (json?.error ?? "Check your workspace and try again."),
      response.status,
      Number(response.headers.get("Retry-After") ?? json?.retryAfter),
    );
  if (!json) throw new ApiError("Refresh and check the last change before trying again.", 502);
  return json;
}

export function useData<T>(
  session: Session,
  path: string | undefined,
  version = "",
  body?: unknown,
  retain = false,
  scope = 0,
) {
  const marker = session.marker;
  const encoded = body === undefined ? "" : JSON.stringify(body);
  const request = JSON.stringify([path, encoded, marker, scope]);
  const key = JSON.stringify([request, version]);
  const [state, set] = useState<{
    marker: string;
    version: string;
    key: string;
    request: string;
    value?: T;
    error?: string;
    status?: number;
    waiting?: boolean;
  }>();
  useEffect(() => {
    if (!path) return;
    const a = new AbortController();
    const load = () =>
      api<T>(
        { marker, admin: false, stream: false },
        path,
        encoded ? "POST" : "GET",
        encoded ? JSON.parse(encoded) : undefined,
        a.signal,
      );
    void readWithBackoff(load, a.signal, () => {
      set((prev) => ({
        key,
        marker,
        request,
        version,
        waiting: true,
        ...(prev?.marker === marker && prev.request === request && { value: prev.value }),
      }));
    })
      .then((value) => {
        if (!a.signal.aborted) set({ marker, key, request, version, value });
      })
      .catch((e: unknown) => {
        if (a.signal.aborted) return;
        const status = e instanceof ApiError ? e.status : 0;
        set((prev) => ({
          key,
          marker,
          request,
          version,
          status,
          error: readable(e),
          ...(status !== 401 &&
            status !== 403 &&
            status !== 404 &&
            status !== 428 &&
            prev?.marker === marker &&
            prev.request === request && { value: prev.value }),
        }));
      });
    return () => a.abort();
  }, [path, encoded, marker, key, request, version]);
  const same = state?.key === key;
  return {
    // Refresh dependent reads only once this response is available.
    version: state?.request === request ? state.version : "",
    busy: !!path && (!same || !!state?.waiting),
    error: same ? state?.error : undefined,
    status: same ? state?.status : undefined,
    current: !!path && state?.request === request && !state.waiting,
    value:
      path && state?.marker === marker && (retain || state.request === request) ? state.value : undefined,
  };
}

export function useWrite(session: Session) {
  const running = useRef(false);
  const last = useRef<{ payload: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(path: string, method: string, values: object) {
    if (running.current) return;
    const payload = JSON.stringify([path, method, values]);
    if (last.current?.payload !== payload) last.current = { payload, key: crypto.randomUUID() };
    const requestKey = last.current.key;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await api<Receipt>(session, path, method, { ...values, requestKey });
      last.current = null;
      playIconSound(Commit);
      return result;
    } catch (e) {
      setError(readable(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { submit, busy, error, setError };
}

export function columnsEqual(a: Presentation["columns"], b: Presentation["columns"]) {
  return (
    a.length === b.length &&
    a.every(
      (v, i) =>
        columnKey(v) === columnKey(b[i]) &&
        (typeof v === "string" ||
          (typeof b[i] !== "string" && v.definitionRevision === b[i].definitionRevision)),
    )
  );
}
