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
