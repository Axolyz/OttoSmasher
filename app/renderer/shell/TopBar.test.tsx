import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { Hello } from "../api/types";
import { useApp } from "../state/store";
import { TopBar } from "./TopBar";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useApp.setState(useApp.getInitialState(), true);
});

it("cancels a BPM draft on Escape and commits once on Enter or blur, outside composition", async () => {
  const request = vi.fn(async (method: string, params: unknown) => ({
    ok: true, r: method === "rhythm.bpm" ? { bpm: 120 } : method === "rhythm.setBpm" ? params : method.startsWith("agent.") ? [] : null,
  }));
  vi.stubGlobal("otto", {
    app: { platform: "darwin", locale: "zh-CN" },
    core: { request, onEvent: () => () => {} },
    player: { stopAudition: vi.fn(), position: () => null },
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  useApp.setState({ hello: {} as Hello, core: { state: "ready" } });
  const user = userEvent.setup();
  render(<TopBar />);
  const field = await screen.findByDisplayValue("120");
  const writes = () => request.mock.calls.filter(([method]) => method === "rhythm.setBpm");
  await user.clear(field);
  await user.type(field, "135{Escape}");
  expect(writes()).toEqual([]);
  expect(screen.getByDisplayValue("120")).toBe(field);
  await user.clear(field);
  await user.type(field, "130");
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  expect(writes()).toEqual([]);
  await user.keyboard("{Enter}");
  expect(writes()).toEqual([["rhythm.setBpm", { bpm: 130 }]]);
  await user.clear(field);
  await user.tab();
  expect(writes()).toHaveLength(2);
  expect(writes()[1]).toEqual(["rhythm.setBpm", { bpm: null }]);
});
