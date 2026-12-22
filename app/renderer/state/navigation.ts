// DECISIONS §13. Only explicit jumps create history. Each viewer reports its live
// position, so scrolling, selecting, editing and listening never grow the stacks.
import { useLayoutEffect } from "react";
import { create } from "zustand";
import { call, CoreFailure } from "../api/core";
import { errorText, t } from "../i18n";
import { useApp, type SourceJump } from "./store";

type Range = { a: number; b: number };
type SamplePosition = { page: "library"; id: string; range?: Range; cursor?: number }; // 资产局部秒
export type Position = SamplePosition | ({ page: "sources" } & SourceJump); // 原素材秒
// An asset-only search hit may have no sample detail to restore. Keep its page.
type Entry = Position | { page: Position["page"]; pageOnly: true };
type Direction = "back" | "forward";
type History = Record<Direction, Entry[]> & { busy: boolean; sample: SamplePosition | null };
export const useNavigation = create<History>(() => ({ back: [], forward: [], busy: false, sample: null }));

const viewers: Partial<Record<Position["page"], Position>> = {};
export function usePosition(position: Position) {
  useLayoutEffect(() => {
    viewers[position.page] = position;
    return () => { delete viewers[position.page]; };
  });
}

function current(): Entry | undefined {
  const { page } = useApp.getState();
  return page === "library" || page === "sources" ? viewers[page] ?? { page, pageOnly: true } : undefined;
}

function same(a: Entry, b: Entry) {
  if ("pageOnly" in a || "pageOnly" in b) return a.page === b.page;
  if (a.page === "library" && b.page === "library") {
    return a.id === b.id && a.range?.a === b.range?.a && a.range?.b === b.range?.b;
  }
  return a.page === "sources" && b.page === "sources" && a.sourceId === b.sourceId &&
    a.assetId === b.assetId && a.a === b.a && a.b === b.b;
}

function append(stack: Entry[], from: Entry | undefined, to: Entry) {
  if (!from || same(from, to) || (stack.length && same(stack.at(-1)!, from))) return stack;
  return [...stack.slice(-99), from];
}

async function valid(to: Entry) {
  if ("pageOnly" in to) return true;
  try {
    if (to.page === "library") {
      await call("samples.get", { id: to.id });
    } else {
      const row = await call("sources.get", { id: to.sourceId });
      if (row.media_state === "released" && (to.assetId || to.b > to.a)) return false;
      if (to.assetId && (await call("assets.get", { id: to.assetId })).source_id !== to.sourceId) return false;
    }
    return true;
  } catch (e) {
    if (e instanceof CoreFailure && ["source-not-found", "asset-not-found", "sample-not-found"].includes(e.wire.code)) return false;
    throw e;
  }
}

// Re-read the destination before moving. Missing history entries can be skipped,
// but a failed direct jump must leave the current view and audio intact.
export async function navigate(request: Position | Direction) {
  const history = useNavigation.getState();
  if (history.busy) return;
  const app = useApp.getState();
  const from = current();
  const direction = typeof request === "string" ? request : null;
  const candidates = typeof request === "string" ? [...history[request]] : [request];
  if (!candidates.length) return;
  useNavigation.setState({ busy: true });
  try {
    while (candidates.length) {
      const to = candidates.pop()!;
      if (!(await valid(to))) continue;
      if (app.page !== useApp.getState().page) return;
      const back = direction === "back" ? candidates : append(history.back, from, to);
      const forward = direction === "forward" ? candidates : direction === "back" ? append(history.forward, from, to) : [];
      useNavigation.setState({ back, forward, sample: "id" in to ? to : null });
      if ("id" in to) app.setOpenSample(to.id);
      if ("sourceId" in to) app.setSourceJump(to);
      app.setPage(to.page);
      return;
    }
    if (direction) useNavigation.setState({ [direction]: [] });
    app.toast({ text: t("nav.unavailable"), tone: "error" });
  } catch (e) {
    app.toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
  } finally {
    useNavigation.setState({ busy: false });
  }
}
