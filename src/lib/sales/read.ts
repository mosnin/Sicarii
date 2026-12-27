import { workspaceFetch } from "@/lib/workspace-fetch";
import { ApiError, readWithBackoff } from "./records/refresh";

// GET only. Changing workspaces, changing the query or closing a surface
// aborts both the request and its one optional Retry-After delay.
export function salesRead<T>(
  query: string,
  marker: string | null | undefined,
  signal: AbortSignal,
  waiting: (message: string) => void,
) {
  return readWithBackoff(
    async (): Promise<T> => {
      const res = await workspaceFetch("/api/sales?" + query, {
        cache: "no-store",
        signal,
        headers: marker ? { "x-scalar-view": marker } : {},
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body)
        throw new ApiError(
          body?.error ?? "Could not load current work.",
          res.status,
          Number(res.headers.get("Retry-After") ?? body?.retryAfter),
        );
      return body;
    },
    signal,
    (delay) => waiting(`Retrying in ${delay} ${delay === 1 ? "second" : "seconds"}.`),
  );
}
