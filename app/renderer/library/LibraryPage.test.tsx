import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useApp } from "../state/store";
import { useLibraryBrowse } from "./useLibraryBrowse";
import { LibraryPage } from "./LibraryPage";

const row = { id: "s", nature: "pitched", name: "test", people: [], start: 0, end: 2, duration: 2,
  source_start: 0, analysis: "ok", tags: [], version: 1 };
const ok = (r: unknown) => ({ ok: true, r });
const request = vi.fn();
beforeEach(() => {
  request.mockReset().mockImplementation(async (name: string) =>
    ok(name === "samples.list" ? { rows: [row], total: 100 } : name === "ui.get" ? {} : []));
  vi.stubGlobal("otto", { core: { request, onEvent: () => () => {} } });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  useApp.setState({ core: { state: "ready" } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useApp.setState(useApp.getInitialState(), true);
});

function delay(method: string) {
  const normal = request.getMockImplementation()!;
  let resolve!: (value: ReturnType<typeof ok>) => void;
  const pending = new Promise<ReturnType<typeof ok>>(done => { resolve = done; });
  request.mockImplementation((name: string, params: unknown) => name === method ? pending : normal(name, params));
  return async (value: unknown) => act(async () => resolve(ok(value)));
}

it("does not allow checking a previous row while a new filter is loading", async () => {
  const user = userEvent.setup();
  render(<LibraryPage />);
  await screen.findByTestId("sample-row");
  const finish = delay("samples.list");
  await user.click(screen.getByTestId("library-starred"));
  expect(screen.queryByTestId("sample-row")).toBeNull();
  await finish({ rows: [], total: 0 });
  expect(screen.queryByTestId("library-checked")).toBeNull();
});

it("clearing a selection supersedes an outstanding select-all", async () => {
  const user = userEvent.setup();
  const finish = delay("samples.ids");
  render(<LibraryPage />);
  await user.click(within(await screen.findByTestId("sample-row")).getByRole("checkbox", { hidden: true }));
  await user.click(screen.getByTestId("batch-check-all"));
  await user.click(screen.getByTestId("batch-clear"));
  await finish(["s", "other"]);
  expect(screen.queryByTestId("library-checked")).toBeNull();
});

it("renders late glyphs without an unrelated focus or BPM change", async () => {
  const finish = delay("samples.glyphs");
  render(<LibraryPage />);
  await waitFor(() => expect(request).toHaveBeenCalledWith("samples.glyphs", { ids: ["s"] }));
  await finish({ s: { note: "C#4" } });
  expect(screen.getByTestId("row-analysis").textContent).toContain("C#4");
});

it("invalidates the same sample's glyphs after a nature edit", async () => {
  const normal = request.getMockImplementation()!;
  let reads = 0;
  request.mockImplementation(async (name: string, params: unknown) => name === "samples.glyphs"
    ? ok({ s: ++reads === 1 ? { note: "C#4" } : { blocks: [[0, 1]] } }) : normal(name, params));
  const { result } = renderHook(useLibraryBrowse);
  await waitFor(() => expect(result.current.glyphs.s?.note).toBe("C#4"));
  act(() => result.current.applyEdit(["s"], { nature: "speech" }));
  expect(result.current.glyphs.s?.note).toBeUndefined();
  await waitFor(() => expect(result.current.glyphs.s?.blocks).toEqual([[0, 1]]));
});
