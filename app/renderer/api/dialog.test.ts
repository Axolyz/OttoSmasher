import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useApp } from "../state/store";
import { useDialogRead, useDialogSubmit } from "./dialog";

afterEach(() => {
  cleanup();
  useApp.setState(useApp.getInitialState(), true);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

it("A → B → A 时不借用未重新核实的 A，旧 B 报错不影响重试", async () => {
  const failed = vi.fn(), loaded = vi.fn();
  const reads: ReturnType<typeof deferred<string>>[] = [];
  const hook = renderHook((target: string | null) => useDialogRead(target, () => {
    const read = deferred<string>();
    reads.push(read);
    return read.promise;
  }, { loaded, failed }), { initialProps: "A" as string | null });
  await act(async () => reads[0]!.resolve("old"));
  expect(hook.result.current.data).toBe("old");
  hook.rerender("B");
  hook.rerender("A");
  expect(hook.result.current.data).toBeUndefined();
  await act(async () => reads[1]!.reject("B"));
  expect(failed).not.toHaveBeenCalled();
  await act(async () => reads[2]!.reject("A"));
  expect(failed).toHaveBeenCalledWith("A");
  expect(hook.result.current.pending).toBe(false);
  act(hook.result.current.reload);
  expect(hook.result.current.pending).toBe(true);
  await act(async () => reads[3]!.resolve("new"));
  act(hook.result.current.reload);
  expect(hook.result.current.data).toBe("new");
  expect(hook.result.current.pending).toBe(true);
  hook.rerender(null);
  hook.rerender("A");
  await act(async () => reads[4]!.resolve("late"));
  expect(hook.result.current.data).toBeUndefined();
  expect(loaded.mock.calls).toEqual([["old"], ["new"]]);
});

it("同一轮连续提交只写一次，关窗再开后旧提交不能放开新提交的锁", async () => {
  const close = vi.fn(), failed = vi.fn();
  const hook = renderHook((id: string | null) => useDialogSubmit<string>(id, close, failed),
    { initialProps: "same" as string | null });
  const old = deferred<string>(), current = deferred<string>();
  const write = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const save = () => { void hook.result.current.submit(write); };
  act(() => { save(); save(); });
  expect(write).toHaveBeenCalledOnce();
  hook.rerender(null);
  act(save);
  hook.rerender("same");
  expect(hook.result.current.busy).toBe(false);
  act(save);
  await act(async () => old.reject(new Error("late failure")));
  expect(failed).not.toHaveBeenCalled();
  expect(useApp.getState().toasts.at(-1)?.text).toContain("late failure");
  expect(hook.result.current.busy).toBe(true);
  act(save);
  expect(write).toHaveBeenCalledTimes(2);
  await act(async () => current.resolve("current"));
  expect(hook.result.current.busy).toBe(false);
  expect(close.mock.calls).toEqual([["current"]]);
});
