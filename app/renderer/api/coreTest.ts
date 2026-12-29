import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { useApp } from "../state/store";
import type { CommandName } from "./generated";

// 只替换 preload 边界。页面、组件、事件分发和 Core 错误转换按正常代码执行。
export function setupCoreTests(reply: (method: string) => unknown = () => []) {
  const listeners = new Set<(event: unknown) => void>();
  const waiting = new Map<string, Array<(result: unknown) => void>>();
  const request = vi.fn(async (method: string, _params?: unknown) => {
    const queue = waiting.get(method);
    if (queue) return new Promise(done => queue.push(done));
    return { ok: true, r: reply(method) };
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
    vi.stubGlobal("otto", { core: { request, onEvent: (fn: (event: unknown) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    } } });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    listeners.clear();
    waiting.clear();
    useApp.setState(useApp.getInitialState(), true);
  });

  // 按发出顺序编号，按用例指定的顺序放行，避免靠机器速度撞出竞态。
  function hold(method: CommandName) {
    const queue: Array<(result: unknown) => void> = [];
    waiting.set(method, queue);
    return (index: number, value: unknown, ok = true) => act(async () => {
      if (!queue[index]) throw new Error(`Missing request ${method} #${index}`);
      queue[index](ok ? { ok, r: value } : { ok, e: value });
    });
  }
  const emit = (event: unknown) => act(() => listeners.forEach(fn => fn(event)));
  const changed = (d: Record<string, string[]>) => emit({ e: "data.changed", d });
  return { request, hold, emit, changed };
}
