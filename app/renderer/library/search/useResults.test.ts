import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useApp } from "../../state/store";
import { useResults } from "./useResults";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useApp.setState(useApp.getInitialState(), true);
});

it("retries failed tab restoration on reconnect, without stealing a user-selected tab", async () => {
  let attempts = 0;
  const request = vi.fn(async (method: string) => {
    if (method === "results.list") {
      if (++attempts === 1) return { ok: false, e: { code: "core-not-ready", args: {} } };
      return { ok: true, r: [{ id: "saved", createdAt: "1" }] };
    }
    return { ok: true, r: { activeResult: "saved" } };
  });
  vi.stubGlobal("otto", { core: { request, onEvent: () => () => {} } });
  const hook = renderHook(ready => useResults(ready, "key", undefined, () => {}), { initialProps: true });
  await waitFor(() => expect(useApp.getState().toasts).toHaveLength(1));
  expect(hook.result.current.restored).toBe(false);
  act(() => hook.result.current.setActive("browse"));
  hook.rerender(false);
  hook.rerender(true);
  await waitFor(() => expect(hook.result.current.restored).toBe(true));
  expect(hook.result.current.tabs.map(t => t.id)).toEqual(["saved"]);
  expect(hook.result.current.active).toBe("browse");
  hook.rerender(false);
  hook.rerender(true);
  expect(attempts).toBe(2);
});

it.each([
  { move: true, active: "browse" },
  { move: false, active: "hit" },
])("等待检索时离开又返回 $move，完成后当前标签应为 $active", async ({ move, active }) => {
  const listeners = new Set<(event: unknown) => void>();
  const request = vi.fn(async (method: string) => ({ ok: true, r:
    method === "results.list" ? [] : method === "search.status" ? { status: "running", searchId: "job" }
    : method === "results.page" ? { result: { id: "hit", createdAt: "1", kind: "speech" } } : {},
  }));
  vi.stubGlobal("otto", { core: { request, onEvent: (fn: (event: unknown) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  } } });
  const finish = vi.fn();
  const hook = renderHook(key => useResults(true, key, undefined, finish), { initialProps: "page1" });
  await waitFor(() => expect(hook.result.current.restored).toBe(true));
  await act(async () => { await hook.result.current.start(async () => ({ searchId: "job" }), "speech"); });
  if (move) {
    hook.rerender("page2");
    hook.rerender("page1");
  }
  await act(async () => listeners.forEach(fn => fn({ e: "search.finished", d: { status: "done", searchId: "job", resultId: "hit" } })));
  expect(hook.result.current.tabs.map(t => t.id)).toEqual(["hit"]);
  expect(hook.result.current.active).toBe(active);
  expect(finish).toHaveBeenCalledWith(expect.objectContaining({ id: "hit" }), !move);
});

it("检索排队回执到达前重复按回车只启动一次，失败后能重试", async () => {
  vi.stubGlobal("otto", { core: { request: vi.fn(async () => ({ ok: true, r: { status: "running" } })), onEvent: () => () => {} } });
  const hook = renderHook(() => useResults(false, "key", undefined, () => {}));
  const run = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ searchId: "job" });
  await act(async () => {
    const start = () => hook.result.current.start(run, "speech");
    await Promise.all([start(), start(), start()]);
  });
  expect(run).toHaveBeenCalledOnce();
  expect(hook.result.current.running).toBeNull();
  await act(async () => { await hook.result.current.start(run, "speech"); });
  expect(run).toHaveBeenCalledTimes(2);
  expect(hook.result.current.running?.searchId).toBe("job");
});

it("关闭固定结果失败会告知用户，并保留当前标签以便重试", async () => {
  const request = vi.fn(async (method: string) => {
    if (method === "results.close") return { ok: false, e: { code: "core-not-ready", args: {} } };
    return { ok: true, r: method === "results.list" ? [{ id: "saved", createdAt: "1" }] : { activeResult: "saved" } };
  });
  vi.stubGlobal("otto", { core: { request, onEvent: () => () => {} } });
  const hook = renderHook(() => useResults(true, "key", undefined, () => {}));
  await waitFor(() => expect(hook.result.current.active).toBe("saved"));
  await act(async () => { await hook.result.current.close("saved"); });
  expect(useApp.getState().toasts).toHaveLength(1);
  expect(hook.result.current.active).toBe("saved");
  expect(hook.result.current.tabs.map(t => t.id)).toEqual(["saved"]);
});

it("检索状态查询被拒绝时给出错误并解除占用，下一次可以重新检索", async () => {
  const request = vi.fn(async (method: string) => {
    if (method === "search.status") throw new Error("unreachable");
    return { ok: true, r: {} };
  });
  vi.stubGlobal("otto", { core: { request, onEvent: () => () => {} } });
  const hook = renderHook(() => useResults(false, "key", undefined, () => {}));
  await act(async () => { await hook.result.current.start(async () => ({ searchId: "lost" }), "speech"); });
  expect.soft(hook.result.current.running).toBeNull();
  expect.soft(useApp.getState().toasts[0]?.text).toContain("unreachable");
  request.mockResolvedValueOnce({ ok: true, r: { searchId: "next", status: "running" } });
  await act(async () => { await hook.result.current.start(async () => ({ searchId: "next" }), "speech"); });
  expect(hook.result.current.running?.searchId).toBe("next");
});
