// Client-side backoff for idempotent reads only. Do not pass a mutation
// to this helper. A refreshed view, unmount or workspace change aborts the
// delayed operation before a new request can be issued.
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

function waitForReset(seconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(
      () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      },
      seconds * 1000 + 100,
    );
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function readWithBackoff<T>(
  load: () => Promise<T>,
  signal: AbortSignal,
  delay: (seconds: number) => void,
) {
  signal.throwIfAborted();
  try {
    return await load();
  } catch (error) {
    const retry = error instanceof ApiError && error.status === 429 ? error.retryAfter : undefined;
    if (!retry || !Number.isInteger(retry) || retry < 1 || retry > 60) throw error;
    signal.throwIfAborted();
    delay(retry);
    await waitForReset(retry, signal);
    signal.throwIfAborted();
    return load();
  }
}
