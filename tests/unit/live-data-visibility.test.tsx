// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/client/api", () => ({ api: request }));
import { useLiveData } from "../../src/components/live-data";

let visibility: DocumentVisibilityState;
beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  request.mockReset().mockResolvedValue({ value: 1 });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
const settle = () => act(async () => { await Promise.resolve(); });

it("pauses background requests and refreshes once when the tab becomes visible", async () => {
  const { result, unmount } = renderHook(() => useLiveData("/api/admin/email/limits", 30000));
  await settle();
  expect(request).toHaveBeenCalledTimes(1);
  act(() => { visibility = "hidden"; document.dispatchEvent(new Event("visibilitychange")); });
  await act(async () => { await vi.advanceTimersByTimeAsync(180000); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(result.current.data).toEqual({ value: 1 });
  await act(async () => { visibility = "visible"; document.dispatchEvent(new Event("visibilitychange")); });
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(request).toHaveBeenCalledTimes(3);
  unmount();
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(request).toHaveBeenCalledTimes(3);
});

it("keeps manual refresh available and does not overlap a slow request", async () => {
  visibility = "hidden";
  let complete!: (value: unknown) => void;
  request.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  const { result } = renderHook(() => useLiveData("/api/admin/notifications", 30000));
  await settle();
  expect(request).not.toHaveBeenCalled();
  let first!: Promise<void>, second!: Promise<void>;
  act(() => { first = result.current.reload(); second = result.current.reload(); });
  expect(first).toBe(second);
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => { complete({ jobs: [] }); await first; });
  expect(result.current.data).toEqual({ jobs: [] });
  await act(async () => { await vi.advanceTimersByTimeAsync(120000); });
  expect(request).toHaveBeenCalledTimes(1);
});

it("retains the last successful data and backs off after a failed refresh", async () => {
  const { result } = renderHook(() => useLiveData("/api/admin/email/limits", 30000));
  await settle();
  request.mockRejectedValueOnce(new Error("Temporary read failure"));
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(result.current.stale).toBe(true);
  expect(result.current.data).toEqual({ value: 1 });
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(request).toHaveBeenCalledTimes(3);
  expect(result.current.stale).toBe(false);
});
