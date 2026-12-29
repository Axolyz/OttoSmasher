import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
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
  vi.useRealTimers();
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

it("finishes a row click before applying text entered just before the press", async () => {
  const user = userEvent.setup();
  render(<LibraryPage />);
  const target = await screen.findByTestId("sample-row");
  const finish = delay("samples.list");
  const detail = delay("samples.get");
  await user.type(screen.getByTestId("library-search"), "test");
  await user.pointer({ target, keys: "[MouseLeft>]" });
  expect(target.isConnected).toBe(true);
  await user.pointer({ target, keys: "[/MouseLeft]" });
  await waitFor(() => expect(request).toHaveBeenCalledWith("samples.get", { id: row.id }));
  await waitFor(() => expect(request).toHaveBeenCalledWith("samples.list", expect.objectContaining({ text: "test" })));
  expect(screen.queryByTestId("sample-row")).toBeNull();
  await finish({ rows: [row], total: 1 });
  await waitFor(() => expect(screen.getByTestId("sample-row").hasAttribute("data-focus")).toBe(true));
  await detail(null);
});

it("keeps a held row mounted past the debounce and still applies the query on cancellation", async () => {
  render(<LibraryPage />);
  const target = await screen.findByTestId("sample-row");
  const field = screen.getByTestId("library-search");
  const reads = () => request.mock.calls.filter(([method, params]) => method === "samples.list" && params.text === "test");
  vi.useFakeTimers();
  fireEvent.change(field, { target: { value: "test" } });
  fireEvent.pointerDown(target);
  fireEvent.blur(field, { relatedTarget: target });
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(reads()).toHaveLength(0);
  expect(target.isConnected).toBe(true);
  fireEvent.pointerCancel(target);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(reads()).toHaveLength(1);
  expect(request.mock.calls.some(([method]) => method === "samples.get")).toBe(false);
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
  act(() => result.current.applyEdit(new Map([["s", 1]]), { nature: "speech" }));
  expect(result.current.glyphs.s?.note).toBeUndefined();
  await waitFor(() => expect(result.current.glyphs.s?.blocks).toEqual([[0, 1]]));
});

it("翻页迟到或失败时，页码和能操作的行必须对应，之后仍能重试", async () => {
  const { result } = renderHook(useLibraryBrowse);
  await waitFor(() => expect(result.current.rows[0]?.id).toBe("s"));
  const pending: Array<(value: unknown) => void> = [];
  const normal = request.getMockImplementation()!;
  request.mockImplementation((name: string, params: unknown) =>
    name === "samples.list" ? new Promise(resolve => pending.push(resolve)) : normal(name, params));
  act(() => result.current.goto(2));
  expect(result.current.pageNo).toBe(2);
  expect(result.current.rows).toHaveLength(0);
  expect(result.current.pages).toBe(5);
  await waitFor(() => expect(pending).toHaveLength(1));
  await act(async () => pending[0]!({ ok: false, e: { code: "core-not-ready", args: {} } }));
  expect(result.current.pageNo).toBe(1);
  expect(result.current.rows[0]?.id).toBe("s");
  act(() => result.current.goto(2));
  await waitFor(() => expect(pending.length).toBeGreaterThan(1));
  const second = pending.at(-1)!;
  act(() => result.current.goto(3));
  await waitFor(() => expect(pending.at(-1)).not.toBe(second));
  await act(async () => pending.at(-1)!(ok({ rows: [{ ...row, id: "third" }], total: 100 })));
  await act(async () => second(ok({ rows: [{ ...row, id: "second" }], total: 100 })));
  expect(result.current.pageNo).toBe(3);
  expect(result.current.rows[0]?.id).toBe("third");
});

it.each([[0, 1], [1, 0]])("两次后台更新重叠，完成顺序 %i → %i，最终都保留较新版本", async (first, second) => {
  const listeners = new Set<(event: unknown) => void>();
  vi.stubGlobal("otto", { core: { request, onEvent: (fn: (event: unknown) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  } } });
  const { result } = renderHook(useLibraryBrowse);
  await waitFor(() => expect(result.current.rows[0]?.id).toBe("s"));
  vi.useFakeTimers();
  const pending: Array<(value: unknown) => void> = [];
  const normal = request.getMockImplementation()!;
  request.mockImplementation((name: string, params: unknown) =>
    name === "samples.rows" ? new Promise(resolve => pending.push(resolve)) : normal(name, params));
  for (let i = 0; i < 2; i++) {
    act(() => listeners.forEach(fn => fn({ e: "data.changed", d: { sample: ["s"] } })));
    await act(() => vi.advanceTimersByTimeAsync(410));
  }
  expect(pending).toHaveLength(2);
  for (const i of [first, second]) await act(async () => pending[i]!(ok([{ ...row, version: i + 2 }])));
  expect(result.current.rows[0]?.version).toBe(3);
});
