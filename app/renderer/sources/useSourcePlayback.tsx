import { exportSound, exportVideoClip } from "../state/sound";
import { usePosition } from "../state/navigation";
import { type AudioFile } from "../components/AudioButton";
import { audioFile, sourceAudition } from "../state/audition";
import { useCallback, useEffect, useState } from "react";
import type { PlayerState } from "../../shared/protocol";
import { showFailure, CoreFailure } from "../api/core";
import type { AssetInfo, SourceRow } from "../api/types";
import { basename, clock } from "../format";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import { displayName } from "./SourceList";
import { type Sel } from "./Timeline";
import { isTyping, waveKey } from "./waveKeys";

import type { useSourceTimeline } from "./useSourceTimeline";

export function useSourcePlayback(row: SourceRow, timeline: ReturnType<typeof useSourceTimeline>) {
  const {
    toast, requestFlatten, detail, assets, assetSel, setHasVideo, sel, setSel, stamp, tl, pendingZoom,
    zoomNonce, highlight, segs, asset, offset, duration, editing, stopEdit,
  } = timeline;
  const [loaded, setLoaded] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<[number, number] | null>(null);
  const [state, setState] = useState<PlayerState | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  // 播放器：打开原片（换音源时只换音轨 / 外挂声部，选区保留）
  useEffect(() => {
    let live = true;
    setLoaded(null);
    setOpenError(null);
    window.otto.player
      .openSource(row.id, asset ? undefined : row.default_audio_stream, asset?.id)
      .then((r) => {
        if (!live) return;
        setHasVideo(r.hasVideo);
        setCoverage(r.coverage);
        setLoaded(asset?.id ?? null);
      })
      .catch((e: { code: string; args: Record<string, unknown> }) => live && setOpenError(errorText(e)));
    return () => {
      live = false;
    };
  }, [row.id, row.version, asset?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () =>
      window.otto.player.onState((st) => {
        if (st.player !== "source") return;
        if (st.gen < stamp.current.gen) return; // 旧代次
        stamp.current = { time: st.time, at: performance.now(), playing: st.playing, gen: st.gen };
        setState(st);
        if (st.error) setOpenError(errorText(st.error));
      }),
    [],
  );
  // 播放头：每帧直接读引擎位置；读不到时才用最近一次推送外推
  const playhead = useCallback(() => {
    const live = window.otto.player.position("source");
    if (live != null) return live;
    const c = stamp.current;
    if (c.time == null) return null;
    return c.playing ? c.time + (performance.now() - c.at) / 1000 : c.time;
  }, []);

  const cov: [number, number] = coverage ?? [0, duration];
  const partial = cov[0] > 1e-3 || cov[1] < duration - 1e-3;
  const covers = (a: number, b: number) => a >= cov[0] - 1e-6 && b <= cov[1] + 1e-6;
  const local = (r: Sel): Sel => ({ a: r.a - offset, b: r.b - offset });
  usePosition({ page: "sources", sourceId: row.id, assetId: asset?.id, a: sel?.a ?? 0, b: sel?.b ?? 0,
    cursor: state?.time ?? sel?.a ?? 0, highlight: highlight ?? undefined });
  const trackReady = !!asset && loaded === asset.id;
  const selLocal = trackReady && sel && covers(sel.a, sel.b) ? local(sel) : null;
  const outOfCover = () => toast({ text: t("sources.outOfCoverage", { a: clock(cov[0]), b: clock(cov[1]) }), tone: "error" });
  useEffect(() => {
    const z = pendingZoom.current;
    if (!z || !asset) return;
    if (z.track && z.track !== asset.id) {
      if (assetSel !== z.track) pendingZoom.current = null;
      return;
    }
    if (z.track && loaded !== z.track) return;
    pendingZoom.current = null;
    // 定位和整句播放互斥。只有时间线缩放要等下一轮，延迟 seek 会清除随后设置的句末截停。
    if (z.play) {
      const from = Math.max(cov[0], z.a), to = Math.min(cov[1], z.b);
      if (from >= to) return void outOfCover();
      playBounded(from, to);
    } else {
      window.otto.player.seek(z.cursor ?? z.a);
    }
    if (z.zoom) setTimeout(() => tl.current?.zoomTo(z.a, z.b), 0);
  }, [asset, assetSel, zoomNonce, loaded]);
  const audioStreams = (detail?.streams ?? []).filter((x) => x.kind === "audio");
  const playing = state?.playing ?? false;

  const playPause = () => {
    if (playing) return window.otto.player.pause();
    const p = playhead() ?? 0;
    // 只覆盖部分范围的声部：越界明确报错，不回退原混音（05 §5.4）
    if (partial && !(p >= cov[0] - 1e-6 && p < cov[1])) return outOfCover();
    window.otto.player.play();
  };
  const playSel = (loop = false) => {
    if (!sel) return;
    if (!selLocal) return outOfCover();
    playBounded(sel.a, sel.b, loop);
  };
  const seekBy = (d: number) => {
    const p = playhead();
    if (p != null) window.otto.player.seek(Math.max(0, Math.min(duration, p + d)));
  };

  // 导出文件名的“音轨”段（规格 12 §12.1）：原混音 / 声部名
  const exportTrack = asset && asset.origin !== "stream" ? (asset.stem_name ?? t(`track.origin.${asset.origin}`)) : t("track.original");
  const boundedAudio = useCallback((a: number, b: number) => {
    if (!trackReady || !asset || a < cov[0] - 1e-6 || b > cov[1] + 1e-6 || b <= a)
      throw new CoreFailure({ code: "out-of-coverage", args: { a: clock(cov[0]), b: clock(cov[1]) } });
    const content = t("sources.exportContent", { name: displayName(row), a: clock(a), b: clock(b) });
    return { assetId: asset.id, start: a - offset, end: b - offset, content, track: exportTrack };
  }, [trackReady, asset, cov[0], cov[1], offset, row, exportTrack]);
  function playBounded(a: number, b: number, loop = false) {
    if (!trackReady || !asset || !covers(a, b) || b <= a) return outOfCover();
    const audio = boundedAudio(a, b);
    sourceAudition(row.id, a, b, { ...audio, loop }, audio.content);
  }
  const selectionFile = useCallback((a: number, b: number): AudioFile =>
    audioFile("", () => boundedAudio(a, b)), [boundedAudio]);
  const exportSelection = (r: Sel) => selectionFile(r.a, r.b)(true);

  /** 拉平台（11 §11.1：原片页选区操作栏与波形右键；默认整段 + 段内自动）。外选区是当前音源资产的局部秒 */
  const flattenSel = () => {
    if (!sel || !asset) return;
    if (!selLocal) return outOfCover();
    requestFlatten({ kind: "single", assetId: asset.id, start: selLocal.a, end: selLocal.b, entry: "single" });
  };

  const exportWav = async () => {
    if (!sel || !asset) return;
    if (!selLocal) return outOfCover();
    setExporting(true);
    try {
      const r = await exportSound({ kind: "named", ...boundedAudio(sel.a, sel.b) });
      useApp.getState().setLastExport([r.path]);
      toast({
        text: t(r.reused ? "sources.exportReused" : "sources.exported", { name: basename(r.path) }),
        action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(r.path) },
      });
    } catch (e) {
      showFailure(e);
    } finally {
      setExporting(false);
    }
  };

  /** 「导出 ▾ → 选区视频片段」（规格 12 §12.5）：原声版，画面按原片的有效画面；编码在任务里做 */
  const exportVideo = async () => {
    if (!sel || !asset) return;
    if (!selLocal) return outOfCover();
    try {
      const r = await exportVideoClip({ kind: "range", assetId: asset.id, start: selLocal.a, end: selLocal.b });
      if (r.reused && r.path) {
        useApp.getState().setLastExport([r.path]);
        toast({ text: t("video.reused"), action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(r.path!) } });
      } else toast({ text: t("video.queuedN", { n: 1 }) });
    } catch (e) {
      showFailure(e);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (isTyping(document.activeElement)) return;
    if (editing && e.key === "Escape") {
      // Esc = 放弃（UI_PLAN §3.1）
      e.preventDefault();
      e.stopPropagation();
      stopEdit();
      toast({ text: t("edit.boundsDiscarded") });
      return;
    }
    waveKey(e, {
      playPause,
      playSel,
      mark: (isIn) => {
        const p = playhead();
        if (p == null) return;
        const a = isIn ? p : (sel?.a ?? 0);
        const b = isIn ? (sel?.b ?? duration) : p;
        if (b > a) setSel({ a, b });
      },
      fit: () => tl.current?.fit(),
      zoomSel: () => sel && tl.current?.zoomTo(sel.a, sel.b),
      step: (dir, unit) => (unit === "far" ? seekBy(dir * 5) : unit === "ms" ? seekBy(dir * 0.001) : window.otto.player.step(dir)),
      clearSel: () => (sel ? (setSel(null), true) : false),
    });
  };

  const trackLabel = (o: number) => {
    const st = audioStreams.find((x) => x.ordinal === o);
    const parts = [t("sources.trackN", { n: o + 1 }), st?.language ?? t("sources.langUnknown"), st?.title ?? st?.codec ?? ""];
    return parts.filter(Boolean).join(" · ");
  };

  /** 音源下拉里的名字：容器音轨“第 n 条音轨 · 语言 · 编码”；其他“模型 · 声部”，只覆盖部分范围的写出范围 */
  const assetLabel = (a: AssetInfo) => {
    if (a.origin === "stream") return trackLabel(a.stream_ordinal ?? 0);
    const base = [a.production?.model ?? t(`track.origin.${a.origin}`), a.stem_name ?? ""].filter(Boolean).join(" · ");
    const off = a.hangOffset ?? 0;
    return a.isFullTrack ? base : t("sources.partialTrack", { name: base, a: clock(off), b: clock(off + a.duration) });
  };
  // 音源（所有者 2026-10-13：原素材页管整条时间线，拉平 / 局部分离 / 回导这些“某一段的另一个版本”属于采样那一侧）：
  // 整轨（容器音轨在前）都列；局部音轨只列盖住播放头的那几个，放在“这里的局部音轨”小节里（正在用的那条总在）
  const phNow = playhead() ?? sel?.a ?? null;
  const sourceOptions = assets
    .filter((a) => a.hangOffset != null)
    .filter((a) => {
      if (a.isFullTrack || a.id === asset?.id) return true;
      const o = a.hangOffset;
      return phNow != null && o != null && phNow >= o - 1e-6 && phNow <= o + a.duration + 1e-6;
    })
    .sort((x, y) => Number(x.origin !== "stream") - Number(y.origin !== "stream") || Number(!x.isFullTrack) - Number(!y.isFullTrack));
  const trackName = asset ? assetLabel(asset) : "";
  const setViewerAsset = useApp((st) => st.setViewerAsset);
  useEffect(() => setViewerAsset(asset ? { sourceId: row.id, id: asset.id, label: trackName } : null), [row.id, asset?.id, trackName, setViewerAsset]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => setViewerAsset(null), [setViewerAsset]);
  const ph = playhead();
  // 画内字幕 = 文本层的段（所有者 2026-10-09）
  // 容许 1 毫秒：单击台本行跳到段开头时，引擎报回的位置可能比开头早一点点
  const subtitleNow = ph == null ? null : segs.filter((a) => ph >= a.start - 1e-3 && ph < a.end).map((a) => a.text).join("\n") || null;
  const commitSel = (which: "a" | "b") => (v: number) => {
    const a = which === "a" ? v : (sel?.a ?? 0);
    const b = which === "b" ? v : (sel?.b ?? duration);
    if (!(a >= 0 && b <= duration + 1e-9 && b > a)) return false;
    setSel({ a, b });
    return true;
  };
  return {
    loaded, openError, exporting, playhead, cov, covers, trackReady, selLocal, outOfCover, playing, playPause,
    playSel, playBounded, selectionFile, exportSelection, flattenSel, exportWav, exportVideo, onKey,
    trackLabel, assetLabel, sourceOptions, trackName, ph, subtitleNow, commitSel,
  };
}
