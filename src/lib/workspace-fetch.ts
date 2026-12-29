/**
 * Attach the identity of the rendered shell to local API requests. It never
 * chooses a workspace. The server resolves the signed cookie independently
 * and rejects a mismatch if another tab has since changed it. Explicit
 * snapshots (e.g. a long-running Sales action) keep their original marker.
 */
export function workspaceFetch(path: string, init?: RequestInit) {
  if (typeof document === "undefined" || !path.startsWith("/api/")) return fetch(path, init);
  const marker = document.querySelector<HTMLElement>(".app-shell[data-scalar-view]")?.dataset.scalarView;
  if (!marker) return fetch(path, init);
  const headers = new Headers(init?.headers);
  if (!headers.has("x-scalar-view")) headers.set("x-scalar-view", marker);
  return fetch(path, { ...init, headers, mode: "same-origin" });
}
