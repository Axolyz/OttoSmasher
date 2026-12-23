import { cutRange } from "./lookupSegments";
import { showFailure } from "../api/core";
import { exportSound, renderSound } from "../state/sound";
import { navigate, type Position } from "../state/navigation";
import { type AudioFile } from "../components/AudioButton";
import { useState } from "react";
import { CoreFailure, call } from "../api/core";
import type { ResultRow } from "../api/types";
import { type MenuItems, useContextMenu } from "../components/Menu";
import { t } from "../i18n";
import { type AuditionVersion, startAudition, stopAudition } from "../state/audition";
import { trackWords, Item } from "./libraryModel";

import type { useLibraryBrowse } from "./useLibraryBrowse";
import type { useLibraryActions } from "./useLibraryActions";

export function useLibraryHits(collection: ReturnType<typeof useLibraryBrowse>, actions: ReturnType<typeof useLibraryActions>) {
  const {
    toast, focusHit, setFocusHit, pad, focus, setFocus, auditionRequest, focusRow, results,
    hitPlaying, resPage, items,
  } = collection;
  const {
    requestFlatten, setVideoFor, reveal, fail, backToSource,
  } = actions;
  const [clipTick, setClipTick] = useState(0);
  const hitMenu = useContextMenu("hit-menu");
  // ---- 命中（09 §9.7、10 §10.2.6）
  const hitRef = (r: ResultRow, i: number) => ({ resultId: results.active, rank: r.rank, index: i });
  const locate = (it: Item, i: number) => {
    const r = it._res;
    if (!r) return;
    if (!r.sample) {
      const h = r.hits[i]!;
      if (r.asset && h.sourceStart != null && h.sourceEnd != null) {
        void navigate({ page: "sources", sourceId: r.asset.sourceId, assetId: r.asset.id, a: h.sourceStart, b: h.sourceEnd });
      }
      return;
    }
    if (r.state !== "ok") return toast({ text: t(r.state === "stale" ? "error.hit-stale" : "search.row.invalid") });
    setFocus(it.id);
    setFocusHit({ id: it.id, index: i });
  };
  const playHit = (it: Item, i: number, version: AuditionVersion) => {
    const r = it._res;
    if (!r) return;
    const hit = hitRef(r, i);
    if (hitPlaying?.rank === hit.rank && hitPlaying.index === hit.index && auditionRequest?.version === version) {
      return stopAudition();
    }
    // Freeze the actual hit before padding/rendering. It remains locatable after the result tab closes.
    const h = r.hits[i]!;
    const location: Position | undefined = r.sample
      ? { page: "library", id: r.sample.id, range: { a: h.start, b: h.end } }
      : r.asset && h.sourceStart != null && h.sourceEnd != null
        ? { page: "sources", sourceId: r.asset.sourceId, assetId: r.asset.id, a: h.sourceStart, b: h.sourceEnd }
        : undefined;
    return startAudition({ target: { kind: "hit", ref: hit, location }, name: it.name, version }, prepareHit(hit, version));
  };
  const prepareHit = (hit: ReturnType<typeof hitRef>, version: AuditionVersion) => async () => {
    const info = await call("hits.resolve", hit);
    if (version === "original") {
      const p = pad && info.kind === "speech" ? 0.3 : 0;
      const dur = p ? (await call("assets.get", { id: info.assetId })).duration : info.end;
      return { assetId: info.assetId, sampleId: info.sampleId, start: Math.max(0, info.start - p), end: Math.min(dur, info.end + p) };
    }
    if (!info.stretch) throw new CoreFailure({ code: "hit-no-stretch", args: {} });
    return renderSound({ kind: "hit", ...hit, version });
  };
  const planFile = (r: ResultRow, i: number): AudioFile => {
    const hit = { ...hitRef(r, i), wholePlan: true };
    const words = trackWords();
    return async (dragOut, e) => {
      if (e?.altKey && (e.metaKey || e.ctrlKey)) return [(await call("reaper.template", { dragOut, ids: [], hits: [hit], words })).path];
      const version = e?.right || (e?.altKey && e.shiftKey) ? "stretched" : "original";
      return [(await exportSound({ kind: "hit", ...hitRef(r, i), version, scope: "plan" }, dragOut)).path];
    };
  };
  const exportHit = async (r: ResultRow, i: number, version: "original" | "stretched") => {
    try {
      const x = await exportSound({ kind: "hit", ...hitRef(r, i), version });
      reveal(x.path, x.reused);
    } catch (e) {
      fail(e);
    }
  };
  /** 命中导出视频片段（L30、L36）：同一个对话框；语音命中可选卡拍版（命中证据的方案），画面按命中所在采样的有效画面 */
  const videoHit = (it: Item, r: ResultRow, i: number) => {
    if (!r.sample) return;
    const h = r.hits[i]!;
    const base = r.sample.start;
    const label = t("video.hitLabel", { name: it.name, a: (h.start - base).toFixed(2), b: (h.end - base).toFixed(2) });
    setVideoFor({ sample: r.sample, hit: { ...hitRef(r, i), label, stretch: (resPage?.result.kind ?? "speech") === "speech" } });
  };
  const reaperHit = async (r: ResultRow, i: number, kind: "original" | "fitted") => {
    const x = await window.otto.reaper.copy({ ids: [], hits: [hitRef(r, i)], words: trackWords(), kind });
    if (!x.ok) return showFailure(x.e);
    toast({ text: t("reaper.copied", { n: 1 }) });
  };
  const openHitMenu = (it: Item, i: number, e: { clientX: number; clientY: number }) => {
    const r = it._res;
    if (!r) return;
    const h = r.hits[i]!;
    const kind = resPage?.result.kind ?? "speech";
    const base = r.sample ? r.sample.start : 0;
    const common: MenuItems = [
      { id: "locate", label: t("search.hit.locate"), shortcut: "Enter", run: () => locate(it, i) },
      { id: "loop", label: t("search.hit.listen"), run: () => void playHit(it, i, "original") },
      ...(r.sample ? [{ id: "back", label: t("library.backToSource"), disabled: r.sample.source_start == null, run: () => backToSource(r.sample!) }] : []),
      "-",
      ...(r.sample
        ? [
            { id: "save", label: t("search.hit.save"), run: () => { locate(it, i); setClipTick((x) => x + 1); } },
            { id: "flatten", label: t("search.hit.flatten"), run: () => requestFlatten({ kind: "single", assetId: r.sample!.asset_id, start: h.start, end: h.end, entry: "single", sampleId: r.sample!.id }) },
          ]
        : []),
    ];
    const speechOnly: MenuItems =
      kind === "speech" && r.sample
        ? [
            "-",
            { id: "wav", label: t("handoff.wav"), run: () => void exportHit(r, i, "original") },
            { id: "stretched", label: t("handoff.stretchedWav"), run: () => void exportHit(r, i, "stretched") },
            { id: "reaperOriginal", label: t("handoff.reaperOriginal"), run: () => void reaperHit(r, i, "original") },
            { id: "reaperFitted", label: t("handoff.reaperFitted"), run: () => void reaperHit(r, i, "fitted") },
          ]
        : [];
    const videoItem: MenuItems = r.sample ? [{ id: "video", label: t("video.menu"), run: () => videoHit(it, r, i) }] : [];
    hitMenu.open(e, { head: t("search.hit.menuHead", { a: (h.start - base).toFixed(2), b: (h.end - base).toFixed(2), name: it.name }), items: [...common, ...speechOnly, ...videoItem] });
  };
  const focusItem = items.find((x) => x.id === focus) ?? null;
  const focusedResult = focusItem?._res?.state === "ok" && focusRow?.id === focusItem.id ? focusItem._res : null;
  const selectedHit = focusHit?.id === focusRow?.id ? focusHit : null;
  const hitIndex = selectedHit?.index ?? (resPage?.result.kind === "pronunciation" ? 0 : -1);
  const stageHit = focusedResult?.hits[hitIndex];
  const cutIndex = selectedHit?.cut ?? 0;
  const cuts = focusRow ? results.activeTemporary?.groups?.[focusRow.id] ?? [] : [];
  const cut = cuts[hitIndex];
  const range = focusRow ? cutRange(focusRow, cut) : null;
  const stageRange = stageHit?.pronunciation?.cuts[cutIndex] ?? stageHit;
  return {
    clipTick, hitMenu, hitRef, locate, playHit, prepareHit, planFile, openHitMenu, focusItem, focusedResult,
    hitIndex, stageHit, cutIndex, stageRange, cuts, cut, range,
  };
}
