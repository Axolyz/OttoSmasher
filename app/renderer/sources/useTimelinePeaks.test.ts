import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useTimelinePeaks } from "./useTimelinePeaks";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("rejects a pending detail from the same asset after its time offset changes", async () => {
  const peaks = { ok: true, r: { state: "ready", start: 0, step: 0.1 } };
  let complete: () => void;
  const request = vi.fn()
    .mockResolvedValueOnce(peaks)
    .mockImplementationOnce(() => new Promise(resolve => { complete = () => resolve(peaks); }))
    .mockResolvedValue({ ok: true, r: { state: "pending" } });
  vi.stubGlobal("otto", { core: { request, onEvent: () => () => {} } });
  const view: [number, number] = [2, 4];
  const hook = renderHook(offset => useTimelinePeaks("asset", 10, 8, offset, 400, view), { initialProps: 1 });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(hook.result.current.whole?.start).toBe(1);
  hook.rerender(2);
  await waitFor(() => expect(hook.result.current.status).toBe("pending"));
  await act(async () => complete());
  expect(hook.result.current.detail).toBeNull();
  expect(hook.result.current.whole).toBeNull();
});
