import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CoreEvent } from "../../shared/protocol";
import { useThumb } from "./thumbs";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("retains a visible thumbnail during regeneration, then releases it and ignores stale replies", async () => {
  let emit!: (e: CoreEvent) => void;
  const create = vi.fn(() => "blob:1");
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static override createObjectURL = create;
    static override revokeObjectURL = revoke;
  });
  const item = { kind: "sample", size: "list", id: "s1" };
  const ready = { ok: true, r: [{ ...item, state: "ready", data: new Uint8Array(4) }] };
  let complete: () => void;
  const request = vi.fn()
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ ok: true, r: [{ ...item, state: "pending" }] })
    .mockImplementationOnce(() => new Promise(resolve => { complete = () => resolve(ready); }));
  vi.stubGlobal("otto", { core: { request, onEvent: (cb: typeof emit) => { emit = cb; } } });
  const hook = renderHook((id: string) => useThumb("sample", id), { initialProps: "" });
  hook.rerender("s1");
  await waitFor(() => expect(hook.result.current).toBe("blob:1"));
  expect(request).toHaveBeenCalledExactlyOnceWith("thumbs.get", { items: [item] });
  act(() => emit({ e: "data.changed", d: { source: ["source"] } }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(hook.result.current).toBe("blob:1");
  expect(revoke).not.toHaveBeenCalled();
  act(() => emit({ e: "thumbs.ready", d: { items: [item] } }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  hook.unmount();
  emit({ e: "data.changed", d: { sample: ["s1"] } });
  await act(async () => complete());
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:1");
  expect(create).toHaveBeenCalledTimes(1);
});
