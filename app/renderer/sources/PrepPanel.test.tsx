import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CoreEvent } from "../../shared/protocol";
import type { SourceRow } from "../api/types";
import { useApp } from "../state/store";
import { PrepPanel } from "./PrepPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useApp.setState(useApp.getInitialState(), true);
});

it("skips unrelated source changes and reads just once after returning to the page", async () => {
  vi.useFakeTimers();
  let emit!: (event: CoreEvent) => void;
  const request = vi.fn(async () => ({ ok: true, r: null }));
  vi.stubGlobal("otto", { core: { request, onEvent: (fn: typeof emit) => { emit = fn; return () => {}; } } });
  useApp.setState({ page: "sources" });
  render(<PrepPanel source={{ id: "A", version: 1 } as SourceRow} onAction={() => {}} />);
  const tick = () => act(() => vi.advanceTimersByTimeAsync(1));
  await tick();
  act(() => emit({ e: "data.changed", d: { segment: ["s"], segment_source: ["B"], segment_scoped: ["s"] } }));
  await tick();
  expect(request).toHaveBeenCalledTimes(1);
  act(() => useApp.setState({ page: "library" }));
  act(() => {
    emit({ e: "data.changed", d: { source: ["A"] } });
    emit({ e: "data.changed", d: { asset: ["track"] } });
  });
  await tick();
  expect(request).toHaveBeenCalledTimes(1);
  act(() => useApp.setState({ page: "sources" }));
  await tick();
  expect(request).toHaveBeenCalledTimes(2);
});
