"use client";
import { useEffect, useState } from "react";

// Notifications carry no plan data. Coalesce bursts and refresh a visible
// tab periodically if the stream is unavailable or missed an update.
export function useLiveVersion(stream: boolean) {
  const [version, set] = useState(0);
  const refresh = () => set((n) => n + 1);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let feed: EventSource | undefined;
    function invalidate() {
      if (document.hidden || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!document.hidden) set((v) => v + 1);
      }, 1800);
    }
    function connect() {
      if (document.hidden) {
        feed?.close();
        feed = undefined;
        return;
      }
      if (stream && !feed && typeof EventSource !== "undefined") {
        feed = new EventSource("/api/sales/stream");
        feed.onmessage = invalidate;
      }
    }
    function visible() {
      connect();
      invalidate();
    }
    connect();
    let tick = 0;
    const interval = setInterval(() => {
      if (feed?.readyState !== 1 || ++tick % 4 === 0) invalidate();
    }, 20000);
    document.addEventListener("visibilitychange", visible);
    return () => {
      feed?.close();
      clearInterval(interval);
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [stream]);
  return { version: String(version), refresh };
}
