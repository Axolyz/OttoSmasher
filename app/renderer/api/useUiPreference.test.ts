import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useApp } from "../state/store";
import { useUiPreference } from "./useUiPreference";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useApp.setState(useApp.getInitialState(), true);
});

it("saves only changed preferences, coalesces drags and cancels writes on disconnect", () => {
  vi.useFakeTimers();
  const request = vi.fn(async () => ({ ok: true, r: null }));
  vi.stubGlobal("otto", { core: { request } });
  useApp.setState({ core: { state: "ready" } });
  const hook = renderHook((split: number) => {
    useUiPreference("sources", "listSplit", split, true, 300);
    useUiPreference("sources", "stageSplit", 0.5, true, 300);
  }, { initialProps: 0.2 });
  vi.advanceTimersByTime(300);
  expect(request).not.toHaveBeenCalled();
  hook.rerender(0.3);
  hook.rerender(0.4);
  vi.advanceTimersByTime(300);
  expect(request).toHaveBeenCalledWith("ui.set", { page: "sources", key: "listSplit", value: 0.4 });
  hook.rerender(0.6);
  act(() => useApp.setState({ core: { state: "starting" } }));
  vi.advanceTimersByTime(300);
  expect(request).toHaveBeenCalledTimes(1);
});
