import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useApp } from "../state/store";
import { usePageChanges, usePageRead } from "./pageRead";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useApp.setState(useApp.getInitialState(), true);
});

it("merges changes while hidden and delivers them only once when shown", () => {
  const subscribe = vi.fn((_listener: (e: unknown) => void) => () => {});
  vi.stubGlobal("otto", { core: { onEvent: subscribe } });
  useApp.setState({ page: "sources" });
  const receive = vi.fn();
  renderHook(() => usePageChanges("library", receive));
  const emit = subscribe.mock.calls[0]![0];
  emit({ e: "data.changed", d: { sample: ["a"] } });
  emit({ e: "data.changed", d: { sample: ["b", "a"] } });
  expect(receive).not.toHaveBeenCalled();
  act(() => useApp.setState({ page: "library" }));
  expect(receive.mock.calls).toEqual([[{ sample: ["a", "b"] }, true]]);
});

it("ignores a late reply and loads the newest target upon return", async () => {
  vi.useFakeTimers();
  useApp.setState({ page: "library" });
  let finish!: (value: string) => void;
  const read = vi.fn((key: string) => key === "first" ? new Promise<string>(r => { finish = r; }) : Promise.resolve(key));
  const accept = vi.fn();
  const hook = renderHook(key => usePageRead("library", key, () => read(key), accept), { initialProps: "first" });
  await act(() => vi.advanceTimersByTimeAsync(1));
  act(() => useApp.setState({ page: "sources" }));
  hook.rerender("second");
  hook.rerender("third");
  finish("first");
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(accept).not.toHaveBeenCalled();
  act(() => useApp.setState({ page: "library" }));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(read.mock.calls).toEqual([["first"], ["third"]]);
  expect(accept.mock.calls).toEqual([["third"]]);
});
