import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SourceRow } from "../api/types";
import { useApp } from "../state/store";
import { useSourceTimeline } from "./useSourceTimeline";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useApp.setState(useApp.getInitialState(), true);
});

it("isolates the transcript and edit baseline when the next source fails, then retries on refresh", async () => {
  let broken = true;
  const request = vi.fn(async (name: string, p: { id: string; sourceId: string }) => {
    const ok = (r: unknown) => ({ ok: true, r });
    if (name === "sources.get") return ok({ id: p.id });
    if (name === "assets.listForSource") return ok([{
      id: "track-" + p.sourceId, source_id: p.sourceId, duration: 10, origin: "stream", stream_ordinal: 0,
    }]);
    if (name === "textLayer.list") {
      if (p.sourceId === "B" && broken) return { ok: false, e: { code: "core-not-ready", args: {} } };
      return ok({
        segments: [{ id: "line-" + p.sourceId, version: 7, start: 1, end: 3, text: p.sourceId, speakers: [] }],
        hints: [], tags: [], opeds: [], derived: [{ id: "sample-" + p.sourceId }],
      });
    }
    return ok([]);
  });
  vi.stubGlobal("otto", { core: { request, onEvent: () => () => {} } });
  useApp.setState({ page: "sources", core: { state: "ready" } });
  const { result, rerender } = renderHook(id => useSourceTimeline({
    id, version: 1, duration: 10, has_video: true, default_audio_stream: 0,
  } as SourceRow), { initialProps: "A" });
  await waitFor(() => expect(result.current.segs[0]?.id).toBe("line-A"));
  rerender("B");
  expect(result.current.segs).toEqual([]);
  await waitFor(() => expect(result.current.asset?.id).toBe("track-B"));
  await waitFor(() => expect(useApp.getState().toasts.length).toBeGreaterThan(0));
  expect(result.current.derived).toEqual([]);
  expect(result.current.baseOverlay).toBeNull();
  act(() => result.current.startEdit());
  expect(result.current.editing).toBe(false);
  broken = false;
  act(() => useApp.getState().refreshLists());
  await waitFor(() => expect(result.current.segs[0]?.id).toBe("line-B"));
  act(() => result.current.startEdit());
  act(() => result.current.setEditBands(result.current.baseOverlay!.bands.map(x => ({ ...x, a: 1.1 }))));
  expect(result.current.ops).toEqual([{ entity: "segment", id: "line-B", version: 7, fields: { start: 1.1 } }]);
});
