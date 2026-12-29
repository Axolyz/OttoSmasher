import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { setupCoreTests } from "../api/coreTest";
import { useApp } from "../state/store";
import { useLibraryActions } from "./useLibraryActions";
import { useLibraryBrowse } from "./useLibraryBrowse";

const row = { id: "s", version: 1, name: "start", starred: false, tags: [], nature: "speech" };
const header = { id: "saved", kind: "speech", scope: {}, createdAt: "1" };
const { request, hold, changed } = setupCoreTests(method => {
  switch (method) {
    case "samples.get": return row;
    case "samples.list": return { rows: [row], total: 100 };
    case "ui.get": return {};
    case "results.list": return [header];
    case "results.page": return { result: header, rows: [{ kind: "sample", sample: row }], total: 100 };
    default: return [];
  }
});
beforeEach(() => useApp.setState({ core: { state: "ready" }, page: "library" }));

it.each(["固定结果", "临时候选"])("%s 翻页尚未完成时保留已知页数，失败后回到能重试的位置", async kind => {
  const { result } = renderHook(useLibraryBrowse);
  await waitFor(() => expect(result.current.browseRestored).toBe(true));
  act(() => {
    if (kind === "固定结果") result.current.setResultTab("saved");
    else result.current.openTemporary("agent", ["s"]);
  });
  await waitFor(() => expect(result.current.rows[0]?.id).toBe("s"));
  const method = kind === "固定结果" ? "results.page" : "samples.list";
  const finish = hold(method);
  const calls = () => request.mock.calls.filter(([name]) => name === method).length;
  const before = calls();
  act(() => result.current.goto(2));
  await waitFor(() => expect(calls()).toBeGreaterThan(before));
  expect(result.current.rows).toHaveLength(0);
  expect.soft(result.current.pages).toBe(5);
  await finish(0, { code: "core-not-ready", args: {} }, false);
  expect(result.current.pageNo).toBe(1);
  expect(result.current.rows[0]?.id).toBe("s");
  act(() => result.current.goto(2));
  await waitFor(() => expect(calls()).toBeGreaterThan(before + 1));
  const second = { ...row, id: "second" };
  await finish(calls() - before - 1, kind === "固定结果"
    ? { result: header, rows: [{ kind: "sample", sample: second }], total: 100 }
    : { rows: [second], total: 100 });
  expect(result.current.rows[0]?.id).toBe("second");
});

it("保存回执晚于后台新版到达时，不覆盖最新星标或多加一次版本号", async () => {
  const { result } = renderHook(() => {
    const browse = useLibraryBrowse();
    return { browse, actions: useLibraryActions(browse) };
  });
  await waitFor(() => expect(result.current.browse.rows[0]?.id).toBe("s"));
  const saved = hold("edits.apply");
  const list = hold("samples.list");
  let completed!: Promise<void>;
  await act(async () => { completed = result.current.actions.edit(["s"], { starred: true }, "sample-star"); });
  act(() => result.current.browse.reloadBrowse());
  await list(0, { rows: [{ ...row, starred: false, version: 3 }], total: 100 });
  await saved(0, { edit_id: "first", changes: [{ entity: "sample", id: "s", index: 0 }] });
  await completed;
  expect(result.current.browse.rows[0]).toMatchObject({ starred: false, version: 3 });
});

it("翻页在途收到后台变更，补读刚加载的那一页，保留行序", async () => {
  const { result } = renderHook(useLibraryBrowse);
  await waitFor(() => expect(result.current.rows[0]?.id).toBe("s"));
  vi.useFakeTimers();
  const list = hold("samples.list"), patch = hold("samples.rows");
  act(() => result.current.goto(2));
  changed({ sample: ["x", "y", "z"] });
  await act(() => vi.advanceTimersByTimeAsync(410));
  await list(0, { rows: [{ ...row, id: "x" }, { ...row, id: "y" }], total: 100 });
  expect(request).toHaveBeenCalledWith("samples.rows", { ids: ["x", "y"] });
  await patch(0, [{ ...row, id: "y", version: 3 }, { ...row, id: "x", version: 2 }, { ...row, id: "z" }]);
  expect(result.current.rows.map(r => [r.id, r.version])).toEqual([["x", 2], ["y", 3]]);
});

it("重复设置原本的性质，Core 没产生编辑时不增加版本，也不提供撤销上一步的按钮", async () => {
  const { result } = renderHook(() => {
    const browse = useLibraryBrowse();
    return { browse, actions: useLibraryActions(browse) };
  });
  await waitFor(() => expect(result.current.browse.rows[0]?.id).toBe("s"));
  const saved = hold("edits.apply");
  await act(async () => { void result.current.actions.edit(["s"], { nature: "speech" }, "sample-nature"); });
  await saved(0, { edit_id: null, changes: [] });
  expect.soft(result.current.browse.rows[0]?.version).toBe(1);
  expect(useApp.getState().toasts.some(x => x.action)).toBe(false);
});

it("筛选器与标签计数接连刷新，先发的旧读不能覆盖新读", async () => {
  const filters = hold("filters.list"), facets = hold("tags.facets");
  const { result } = renderHook(useLibraryBrowse);
  await waitFor(() => expect(result.current.browseRestored).toBe(true));
  act(() => { result.current.loadFilters(); result.current.loadFacets(); result.current.loadFacets(); });
  await filters(1, [{ id: "new" }]);
  await facets(1, { counts: [2] });
  await filters(0, [{ id: "old" }]);
  await facets(0, { counts: [1] });
  expect.soft(result.current.filters.map(f => f.id)).toEqual(["new"]);
  expect(result.current.facets).toEqual({ counts: [2] });
});

it("切走又切回同一采样，读取失败不能让第一次的详情重新出现", async () => {
  const { result } = renderHook(useLibraryBrowse);
  await waitFor(() => expect(result.current.rows[0]?.id).toBe("s"));
  act(() => result.current.setFocus("s"));
  await waitFor(() => expect(result.current.focusRow?.id).toBe("s"));
  const finish = hold("samples.get");
  act(() => result.current.setFocus("other"));
  await waitFor(() => expect(request).toHaveBeenCalledWith("samples.get", { id: "other" }));
  act(() => result.current.setFocus("s"));
  expect.soft(result.current.focusRow).toBeNull();
  await waitFor(() => expect(request.mock.calls.filter(([k]) => k === "samples.get")).toHaveLength(3));
  await finish(1, { code: "asset-not-found", args: {} }, false);
  await finish(0, { ...row, id: "other" });
  expect(result.current.focusRow).toBeNull();
  act(() => result.current.reloadFocus());
  await waitFor(() => expect(request.mock.calls.filter(([k]) => k === "samples.get")).toHaveLength(4));
  await finish(2, { ...row, version: 2 });
  expect(result.current.focusRow?.version).toBe(2);
});

it("连续反转两次排序，第二次加载失败后不能继续操作旧行", async () => {
  const { result } = renderHook(useLibraryBrowse);
  await waitFor(() => expect(result.current.rows[0]?.id).toBe("s"));
  const finish = hold("samples.list");
  const direction = result.current.direction;
  act(() => result.current.setDirection(direction === "asc" ? "desc" : "asc"));
  act(() => result.current.setDirection(direction));
  expect.soft(result.current.rows).toHaveLength(0);
  await finish(1, { code: "core-not-ready", args: {} }, false);
  await finish(0, { rows: [{ ...row, id: "other" }], total: 1 });
  expect.soft(result.current.rows).toHaveLength(0);
  act(() => result.current.reloadBrowse());
  await finish(2, { rows: [{ ...row, version: 2 }], total: 1 });
  expect(result.current.rows[0]?.version).toBe(2);
});
