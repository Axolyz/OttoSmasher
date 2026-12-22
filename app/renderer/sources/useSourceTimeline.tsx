import { takeSource } from "../state/navigation";
import { usePageChanges, usePageRead } from "../api/pageRead";
import { segmentsChanged, timelineChanged } from "../api/changes";
import { useEffect, useMemo, useRef, useState } from "react";
import { showFailure, call } from "../api/core";
import type { AssetAlignment, AssetInfo, EditOp, RangeTagRow, SfxHint, SourceDetail, SourceRow, TextSegment } from "../api/types";
import { basename } from "../format";
import { t } from "../i18n";
import { useUndo } from "../shell/useUndo";
import { useApp } from "../state/store";
import { noSubtitles } from "./rowInfo";
import { useAlignmentImpact } from "./useAlignmentImpact";
import { boundaries, limits, moveBoundary } from "./bounds";
import { type Layer, type LayerBand, type Sel, type TimelineHandle } from "./Timeline";
import { type Oped as OpedRange } from "./Transcript";
import { LayerId, LaneId, Derived, ENTITY, VOWEL_LABELS } from "./sourceLayers";

export function useSourceTimeline(row: SourceRow) {
  const toast = useApp((st) => st.toast);
  const requestFlatten = useApp((st) => st.requestFlatten);
  const requestSpeech = useApp((st) => st.requestSpeech);
  const [detail, setDetail] = useState<SourceDetail | null>(null);
  const [assets, setAssets] = useState<AssetInfo[]>([]);
  // 当前音源：资产 ID（容器音轨或分离声部）；null = 该原片的分析音轨
  const [assetSel, setAssetSel] = useState<string | null>(null);
  const [addingTrack, setAddingTrack] = useState(false);
  const addTrack = async () => {
    setAddingTrack(true);
    try {
      const [path] = await window.otto.files.pick("media-one");
      if (!path) return;
      const result = await call("tracks.addExternal", { id: row.id, path });
      setAssetSel(result.assetId);
      toast({ text: t(result.existing ? "sources.trackAlreadyAdded" : "sources.trackAdded", { name: basename(path) }) });
    } catch (e) {
      showFailure(e);
    } finally {
      setAddingTrack(false);
    }
  };
  const [hasVideo, setHasVideo] = useState(row.has_video);
  const [sel, setSel] = useState<Sel | null>(null);
  const stamp = useRef({ time: null as number | null, at: 0, playing: false, gen: -1 });
  const tl = useRef<TimelineHandle>(null);
  const undo = useUndo();
  // 换原片：选区清空，音源回到该原片的分析音轨（查看器不重建，画布保持不变）
  useEffect(() => {
    setSel(null);
    setAssetSel(null);
    pendingZoom.current = null;
    setHighlight(null);
    setDetail(null);
    setAssets([]);
    stamp.current = { time: null, at: 0, playing: false, gen: -1 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id]);

  // 「返回原素材」带来的区间（所有者 2026-10-12）：选区 = 采样的原素材起止，音源换到采样来自的整轨（永远不是局部成品），
  // “采样”车道上突出这个采样，时间线放大到它并把播放头放到起点
  const jump = useApp((st) => st.sourceJump);
  const voiceSourcePage = useApp((st) => st.voiceSourcePage);
  const setJump = useApp((st) => st.setSourceJump);
  const pendingZoom = useRef<(Sel & { cursor?: number; zoom: boolean; track?: string | null; play?: boolean }) | null>(null);
  const [zoomNonce, setZoomNonce] = useState(0);
  const [highlight, setHighlight] = useState<string | null>(null);
  useEffect(() => {
    if (!jump || jump.sourceId !== row.id) return;
    if (!(jump.b > jump.a) && jump.cursor == null) return setJump(null);
    setSel(jump.b > jump.a ? { a: jump.a, b: jump.b } : null);
    if (jump.assetId) setAssetSel(jump.assetId);
    setHighlight(jump.highlight ?? null);
    if (jump.highlight) setLaneIds((ids) => new Set([...ids, "derived"]));
    pendingZoom.current = { a: jump.a, b: jump.b, zoom: jump.b > jump.a && jump.zoom !== false, cursor: jump.cursor, track: jump.assetId };
    setZoomNonce((n) => n + 1); // 音轨已经加载时也要放大（资产没变，下面的效果不会因资产重跑）
    setJump(null);
  }, [jump, row.id, setJump]);

  // 文本层的段（台本、画面内字幕、时间线）、音效提示、区段标签、OP/ED、派生采样；导入、编辑后刷新
  const [segs, setSegs] = useState<TextSegment[]>([]);
  const [hints, setHints] = useState<SfxHint[]>([]);
  const [rtags, setRtags] = useState<RangeTagRow[]>([]);
  const [opeds, setOpeds] = useState<OpedRange[]>([]);
  const [derived, setDerived] = useState<Derived[]>([]);
  const [annNonce, setAnnNonce] = useState(0);
  const [phNonce, setPhNonce] = useState(0);
  usePageChanges("sources", (d) => {
    const c = d;
    if (c.translation?.includes(row.id) || c.setting?.some((k) => k.startsWith("subtitle.translation_")) || segmentsChanged(c, row.id) || c.sfx_hint || c.range_tag || c.oped || c.source?.includes(row.id) || timelineChanged(c)) setAnnNonce((n) => n + 1);
    if (c.measure) setPhNonce((n) => n + 1); // 语音分析结果、人工修正（属于原素材时间线，不一定有采样）
  });
  // 只按内容调整（所有者 2026-10-07：原片只有一种）：没有视频又没有字幕时上面一行缩矮
  const compact = !hasVideo && noSubtitles(row);
  const [overlayId, setOverlayId] = useState<LayerId>("sub");
  const [laneIds, setLaneIds] = useState<Set<LaneId>>(new Set(["hint", "seg", "ph", "derived"]));
  // 音素层（08 §8.8）：各段的音素换到当前音源上（音素属于原素材时间线，所有者 2026-10-12；不含人声的轨没有音素层；多段同时显示）；
  // 原片页「语音分析」直接分析台词段，不需要先建采样。资产局部秒 + offset = 原片秒
  const [aligned, setAligned] = useState<AssetAlignment[]>([]);
  const phOffset = useRef(0);
  // 资料（分离完成等资产变化时刷新音源列表）。音源与偏移要在图层（layer）之前定下来：资产作用域的区段标签用到它们
  const [assetsNonce, setAssetsNonce] = useState(0);
  usePageChanges("sources", (d) => {
    if ((d as Record<string, string[]>).asset) setAssetsNonce((n) => n + 1);
  });
  usePageRead("sources", jump && jump.sourceId !== row.id ? null : JSON.stringify([row.id, row.version, assetsNonce]),
    () => Promise.all([takeSource(row.id), call("assets.listForSource", { sourceId: row.id })]),
    ([detail, assets]) => { setDetail(detail); setAssets(assets); });

  const mainAsset = useMemo(
    () => assets.find((a) => a.origin === "stream" && a.stream_ordinal === row.default_audio_stream) ?? assets.find((a) => a.origin === "stream") ?? null,
    [assets, row.default_audio_stream],
  );
  // On a cross-source jump, the previous source's assets survive until effects run.
  const selectedAsset = assets.find((a) => a.id === assetSel) ?? mainAsset;
  const asset = selectedAsset?.source_id === row.id ? selectedAsset : null;
  // 原片秒 = 局部秒 + offset（只列未变速的资产）
  const offset = asset ? (asset.hangOffset ?? 0) : 0;
  phOffset.current = offset;
  const timelineKey = JSON.stringify([row.id, asset?.id, annNonce, phNonce]);
  usePageRead("sources", asset ? timelineKey : null,
    () => call("speech.forAsset", { assetId: asset!.id, start: 0, end: asset!.duration }),
    setAligned, () => setAligned([]));
  useEffect(() => { if (!asset) setAligned([]); }, [asset]);
  usePageRead("sources", timelineKey, () => call("textLayer.list", { sourceId: row.id, assetId: asset?.id ?? null }), r => {
    setSegs(r.segments);
    setHints(r.hints);
    setRtags(r.tags);
    setOpeds(r.opeds);
    setDerived(r.derived);
  });

  const layer = (id: LaneId): Layer => {
    if (id === "ph")
      return {
        id,
        label: t("layers.ph"),
        bands: aligned.flatMap((r) =>
          r.phones.map((p) => ({
            a: p.start + phOffset.current,
            b: p.end + phOffset.current,
            label: p.label,
            tone: p.label === "pau" ? ("pause" as const) : VOWEL_LABELS.has(p.label) ? ("vowel" as const) : ("consonant" as const),
          })),
        ),
      };
    // “采样”车道（03 §3.9、R7.6；2026-10-12 前叫派生轨）：该原素材上的所有采样（所有音轨），按原素材起止；单击打开（跳到采样库），重叠时弹出选择菜单；「返回原素材」带来的那个突出显示
    if (id === "derived")
      return { id, label: t("layers.derived"), bands: derived.map((d) => ({ a: d.start, b: d.end, label: d.name, tone: "derived", id: d.id, strong: d.id === highlight })) };
    // 文本层的段：标签 = 段文本（说话人在前，R5.5 只显示名字）
    if (id === "sub")
      return {
        id,
        label: t("layers.sub"),
        bands: segs.map((a) => ({
          a: a.start,
          b: a.end,
          label: a.speakers.length
            ? t("layers.segLabel", { names: a.speakers.join(t("settings.subtitle.speakerSep")), text: a.text.replace(/\n/g, " ") })
            : a.text.replace(/\n/g, " "),
          tone: "line" as const,
          id: `segment:${a.id}`,
        })),
      };
    // 音效提示（作用于整个原片，所有轨可见）
    if (id === "hint") return { id, label: t("layers.hint"), bands: hints.map((h) => ({ a: h.start, b: h.end, label: h.text, tone: "sfx" as const, id: `hint:${h.id}` })) };
    // 区段标签（用户显式画的；资产作用域的只在那条资产上显示）、OP/ED
    return {
      id,
      label: t("layers.seg"),
      bands: [
        ...rtags
          .filter((g) => g.scope !== "asset" || g.scopeAssetId === asset?.id)
          .map((g) => ({
            a: g.scope === "asset" ? g.start + offset : g.start,
            b: g.scope === "asset" ? g.end + offset : g.end,
            label: g.label || g.tags.join(t("settings.subtitle.speakerSep")),
            tone: "seg" as const,
            id: `tag:${g.id}`,
          })),
        ...opeds.map((o) => ({ a: o.start, b: o.end, label: o.kind, tone: "oped" as const, id: `oped:${o.id}` })),
      ],
    };
  };
  // 时间线长度 = 原片（分析音轨）时长；分离声部画在它的覆盖范围上
  const duration = mainAsset?.duration ?? row.duration;
  // 编辑覆盖层边界（UI_PLAN §3.1、03 §3.5.4）：工作副本在本地，保存 = 一次可撤销的编辑（只改时间标注 / OP/ED，不移动采样 R4.11）
  const [editBands, setEditBands] = useState<LayerBand[] | null>(null);
  const [editFocus, setEditFocus] = useState<string | null>(null);
  const editing = editBands != null;
  // 短音频原片没有字幕：只有派生采样车道
  const baseOverlay = overlayId === "none" ? null : layer(overlayId);
  const overlay = baseOverlay && editBands ? { ...baseOverlay, bands: editBands } : baseOverlay;
  const lanes = (["sub", "hint", "seg", "ph", "derived"] as const)
    .filter((id) => laneIds.has(id) && id !== overlayId && (id !== "derived" || derived.length > 0) && (id !== "ph" || aligned.length > 0) && (id !== "hint" || hints.length > 0))
    .map(layer);

  const startEdit = () => {
    if (!baseOverlay) return;
    setBaseline({ bands: baseOverlay.bands, editRef });
    setEditBands(baseOverlay.bands);
    setEditFocus(null);
  };
  const stopEdit = () => {
    setBaseline(null);
    setEditBands(null);
    setEditFocus(null);
  };
  const editRef = (id: string) => {
    const [kind, key] = id.split(":") as [string, string];
    const version =
      kind === "segment"
        ? segs.find((a) => a.id === key)?.version
        : kind === "hint"
          ? hints.find((a) => a.id === key)?.version
          : kind === "tag"
            ? rtags.find((a) => a.id === key)?.version
            : opeds.find((o) => o.id === key)?.version;
    return { entity: ENTITY[kind]!, id: key, version };
  };
  // 保存和预览都以进入编辑时的区间与版本为准，避免覆盖其他人随后写入的边界。
  const [baseline, setBaseline] = useState<{ bands: LayerBand[]; editRef: typeof editRef } | null>(null);
  const ops = useMemo(() => {
    if (!editBands || !baseline) return [];
    const before = new Map(baseline.bands.map((b) => [b.id, b]));
    const ops: EditOp[] = [];
    const done = new Set<string>();
    for (const b of editBands) {
      const o = b.id ? before.get(b.id) : undefined;
      if (!b.id || !o || done.has(b.id) || (o.a === b.a && o.b === b.b)) continue;
      done.add(b.id);
      const r = baseline.editRef(b.id);
      const fields: Record<string, number> = {};
      // 资产作用域的区段标签存资产局部秒
      const shift = b.id.startsWith("tag:") && rtags.find((g) => `tag:${g.id}` === b.id)?.scope === "asset" ? offset : 0;
      if (o.a !== b.a) fields.start = b.a - shift;
      if (o.b !== b.b) fields.end = b.b - shift;
      ops.push({ entity: r.entity, id: r.id, version: r.version, fields });
    }
    return ops;
  }, [editBands, baseline, rtags, offset]);
  const impact = useAlignmentImpact(ops);
  const saveEdit = async () => {
    if (!ops.length) return stopEdit();
    try {
      await call("edits.apply", { batch: { label: { code: "bounds-edit", args: { n: ops.length } }, ops: await impact.guarded(ops) } });
      stopEdit();
      toast({ text: t("edit.boundsSaved", { n: ops.length }), action: { label: t("edit.boundsUndo"), run: () => void undo() } });
    } catch (e) {
      showFailure(e);
    }
  };
  const focusBand = editing ? (editBands.find((b) => b.id === editFocus) ?? null) : null;
  // 表单里改开始/结束：与该图层的拖动规则一致。
  const commitEdge = (side: "a" | "b") => (v: number) => {
    if (!editBands || !focusBand?.id) return false;
    const eb = editBands.filter((x) => x.id).map((x) => ({ key: x.id!, a: x.a, b: x.b }));
    const independent = overlayId === "sub";
    const all = boundaries(eb, independent);
    const i = all.findIndex((x) => x.items.some((it) => it.key === focusBand.id && it.side === side));
    if (i < 0) return false;
    const lim = limits(all, i, eb, duration, independent);
    if (v < lim[0] - 1e-9 || v > lim[1] + 1e-9) return false;
    const moved = new Map(moveBoundary(eb, all[i]!, v, lim).map((x) => [x.key, x]));
    setEditBands(editBands.map((x) => (x.id && moved.has(x.id) ? { ...x, a: moved.get(x.id)!.a, b: moved.get(x.id)!.b } : x)));
    return true;
  };
  useEffect(() => stopEdit(), [row.id, overlayId]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    toast, requestFlatten, requestSpeech, detail, assets, assetSel, setAssetSel, addingTrack, addTrack,
    hasVideo, setHasVideo, sel, setSel, stamp, tl, undo, voiceSourcePage, pendingZoom, zoomNonce,
    setZoomNonce, highlight, segs, hints, rtags, opeds, derived, compact, overlayId, setOverlayId, laneIds,
    setLaneIds, asset, offset, layer, duration, setEditBands, editFocus, setEditFocus, editing, baseOverlay,
    overlay, lanes, startEdit, stopEdit, ops, impact, saveEdit, focusBand, commitEdge,
  };
}
