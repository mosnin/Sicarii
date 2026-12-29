import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { ApiError, readWithBackoff } from "@/lib/sales/records/refresh";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("waits for Retry-After before retrying the same read", async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new ApiError("try again", 429, 4))
    .mockResolvedValue("loaded");
  const wait = vi.fn();
  const result = readWithBackoff(fetch, new AbortController().signal, wait);
  await vi.advanceTimersByTimeAsync(3999);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(wait).toHaveBeenCalledWith(4);
  await vi.advanceTimersByTimeAsync(101);
  expect(await result).toBe("loaded");
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("never retries an abandoned view after a workspace switch", async () => {
  const abort = new AbortController();
  const load = vi.fn().mockRejectedValue(new ApiError("try again", 429, 2));
  const result = readWithBackoff(load, abort.signal, vi.fn()).catch((e) => e);
  await vi.advanceTimersByTimeAsync(30);
  abort.abort();
  expect(await result).toMatchObject({ name: "AbortError" });
  await vi.runAllTimersAsync();
  expect(load).toHaveBeenCalledTimes(1);
});
it("stops after a second refusal and leaves uncertain outcomes alone", async () => {
  for (const [status, seconds, attempts] of [
    [429, 5, 2],
    [429, 1000, 1],
    [429, 0, 1],
    [429, NaN, 1],
    [401, 1, 1],
    [403, 1, 1],
    [502, 1, 1],
  ]) {
    const error = new ApiError("refused", status, seconds);
    const load = vi.fn().mockRejectedValue(error);
    const r = readWithBackoff(load, new AbortController().signal, vi.fn()).catch((e) => e);
    await vi.runAllTimersAsync();
    expect(await r).toBe(error);
    expect(load).toHaveBeenCalledTimes(attempts);
  }
});
