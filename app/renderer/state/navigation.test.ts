import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { navigate, openSample, takeSample, useNavigation, type Position } from "./navigation";
import { useApp } from "./store";

const sample = (id: string): Position => ({ page: "library", id });
const request = vi.fn();
beforeEach(() => {
  vi.stubGlobal("otto", { core: { request } });
  request.mockReset().mockResolvedValue({ ok: true, r: {} });
  useApp.setState({ page: "library", openSample: null, sourceJump: null, toasts: [] });
  useNavigation.setState({ back: [], forward: [], sample: null, busy: false });
});
afterEach(() => { vi.unstubAllGlobals(); });

it("skips a deleted destination and keeps the surviving history", async () => {
  useNavigation.setState({ back: [sample("first"), sample("second"), sample("gone")] });
  request.mockResolvedValueOnce({ ok: false, e: { code: "sample-not-found", args: { id: "gone" } } });
  await navigate("back");
  expect(useApp.getState().openSample).toBe("second");
  expect(useNavigation.getState().back).toEqual([sample("first")]);
});

it("keeps the current view and forward stack when the requested audio track no longer belongs to the source", async () => {
  useNavigation.setState({ forward: [sample("keep")] });
  request.mockResolvedValueOnce({ ok: true, r: { media_state: "available" } })
    .mockResolvedValueOnce({ ok: true, r: { source_id: "other" } });
  await navigate({ page: "sources", sourceId: "original", assetId: "track", a: 2, b: 3 });
  expect(useApp.getState().page).toBe("library");
  expect(useApp.getState().sourceJump).toBeNull();
  expect(useNavigation.getState().forward).toEqual([sample("keep")]);
  expect(useApp.getState().toasts).toHaveLength(1);
});

it("does not take the user back after they switch pages during a pending lookup", async () => {
  const pending = navigate(sample("slow"));
  useApp.getState().setPage("sources");
  await pending;
  expect(useApp.getState().page).toBe("sources");
  expect(useApp.getState().openSample).toBeNull();
  expect(useNavigation.getState().busy).toBe(false);
});

it("returns to the existing search page when the original result had no sample detail", async () => {
  await navigate({ page: "sources", sourceId: "audio", a: 4, b: 6 });
  expect(useApp.getState().page).toBe("sources");
  await navigate("back");
  expect(useApp.getState().page).toBe("library");
  expect(useApp.getState().openSample).toBeNull();
});

it("hands a validated sample to its first reader and preserves history for an implicit open", async () => {
  request.mockResolvedValue({ ok: true, r: { id: "x" } });
  await openSample("x");
  expect(await takeSample("x")).toEqual({ id: "x" });
  expect(request).toHaveBeenCalledTimes(1);
  expect(useNavigation.getState().back).toEqual([]);
  await takeSample("x");
  expect(request).toHaveBeenCalledTimes(2);
});
