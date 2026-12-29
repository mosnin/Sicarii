"use client";
import { useEffect, useRef, useState } from "react";

// Notifications carry no plan data. Coalesce bursts and refresh a visible
// tab periodically if the stream is unavailable or missed an update.
export function useLiveVersion(stream: boolean, minIntervalMs = 0) {
  const [version, set] = useState(0);
  const last = useRef(0);
  const refresh = () => {
    last.current = performance.now();
    set((n) => n + 1);
  };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let feed: EventSource | undefined;
    function emit() {
      timer = undefined;
      if (document.hidden) return;
      // Preserve the trailing notification even if the operator refreshed
      // before it arrived. A single mutation can invalidate several reads.
      const now = performance.now();
      const remaining = last.current + minIntervalMs - now;
      if (remaining > 0) {
        timer = setTimeout(emit, Math.ceil(remaining));
        return;
      }
      last.current = now;
      set((v) => v + 1);
    }
    function invalidate() {
      if (document.hidden || timer) return;
      timer = setTimeout(emit, 1800);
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
  }, [stream, minIntervalMs]);
  return { version: String(version), refresh };
}
