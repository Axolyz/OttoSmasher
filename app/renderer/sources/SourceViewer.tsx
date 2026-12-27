import { blockWaveSwitch, useWaveEdit } from "../state/waveEdit";
import { navigate } from "../state/navigation";
import { AudioButton } from "../components/AudioButton";
import { AudioLines, Pencil, Plus, TriangleAlert, Info, Pause, Play, Repeat, SquarePlay, Volume2, VolumeX } from "lucide-react";
import { createContext, type ReactNode, useRef, useState } from "react";
import { showFailure, call } from "../api/core";
import { useThumb } from "../api/thumbs";
import type { SamplePlanSource, SfxHint, SourceRow, TextSegment } from "../api/types";
import { Button } from "../components/Button";
import { Select, TimeField } from "../components/Fields";
import { Menu, type MenuEntry, type MenuItems, useContextMenu } from "../components/Menu";
import { Tip } from "../components/Overlay";
import { SplitPane } from "../components/SplitPane";
import { clock } from "../format";
import { t } from "../i18n";
import { useApp } from "../state/store";
import { type SpectrumScale } from "../components/SpectrumMenu";
import { WaveCard, WaveEditBar, WaveEditHint, WaveEditName, WaveHint, WaveLayers, WaveProcess, WaveSelection } from "../components/WaveCard";
import { ReimportDialog, type ReimportRequest } from "./ReimportDialog";
import { SubtitleQuality } from "./SubtitleQuality";
import { ClipPanel } from "./ClipPanel";
import type { SeparationRequest as SeparationInput } from "../state/store";
import { displayName } from "./rowInfo";
import s from "./Sources.module.css";
import { PhonemeGroups } from "./PhonemeGroups";
import { AnnotationDialog, type AnnTarget } from "./AnnotationDialog";
import { Timeline } from "./Timeline";
import { Transcript } from "./Transcript";
import { LayerId, Derived } from "./sourceLayers";

import { useSourceTimeline } from "./useSourceTimeline";
import { useSourcePlayback } from "./useSourcePlayback";

// 原片查看器（UI_PLAN §4）：画面（原生播放画到画布，底部控制条）、台本（阶段 3）、时间线卡片（音源、适合/放大选区、波形、动作条）。
// 页面头（收起列表、当前原片、⋯）在顶栏里，由 SourcesPage 放。
// 快捷键（UI_PLAN §7，焦点在查看器时）：Space 播放/暂停 · Shift+Space 播放选区（引擎截停）· L 循环选区 ·
// I/O 播放位置设为选区开始/结束 · F 适合窗口 · Z 放大选区 · ←/→ 逐帧 · Shift+←/→ 1 ms · ⌥←/→ ±5 秒 · Esc 清除选区。
const DERIVED_MENU_MAX = 40;
const LAYER_IDS: LayerId[] = ["sub", "hint", "seg", "ph", "none"];
const toggleSet = <T,>(x: Set<T>, v: T, on: boolean) => {
  const n = new Set(x);
  if (on) n.add(v);
  else n.delete(v);
  return n;
};

/** 视频与台词栏之间的分隔条：视频占的比例（所有者 2026-11-05：可拖动、记住） */
export const STAGE_SPLIT = { min: 0.45, max: 0.85, initial: 0.72 };

// 标题操作随页面选择更新，避免重绘整个台本。
export const ViewerHeader = createContext<ReactNode>(null);

export function SourceViewer(props: {
  row: SourceRow;
  onImportSubtitles: () => void;
  onSeparate: (input: SeparationInput) => void;
  stageSplit: number;
  onStageSplit: (r: number) => void;
}) {
  const { row } = props;
  const timeline = useSourceTimeline(row);
  const playback = useSourcePlayback(row, timeline);
  const {
    toast, requestSpeech, assets, setAssetSel, addingTrack, addTrack, hasVideo, sel, setSel, tl, undo,
    voiceSourcePage, pendingZoom, setZoomNonce, highlight, segs, hints, rtags, opeds, derived, compact,
    overlayId, setOverlayId, laneIds, setLaneIds, asset, offset, duration, setEditBands, editFocus,
    setEditFocus, editing, baseOverlay, overlay, lanes, startEdit, stopEdit, impact, saveEdit, focusBand,
    commitEdge,
  } = timeline;
  const {
    loaded, openError, exporting, playhead, cov, covers, trackReady, selLocal, outOfCover, playing, playPause,
    playSel, playBounded, selectionFile, exportSelection, flattenSel, exportWav, exportVideo, onKey,
    assetLabel, sourceOptions, trackName, subtitleNow, commitSel,
  } = playback;
  const [quality, setQuality] = useState(false);
  const [clipOpen, setClipOpen] = useState(false);
  // 从段 / 提示建一个采样（场景 F：看片时直接从这句建）：小面板贴着右键位置出现
  const [clipFrom, setClipFrom] = useState<{ from: SamplePlanSource; at: { x: number; y: number } } | null>(null);
  const [muted, setMuted] = useState(false);
  const [reimport, setReimport] = useState<ReimportRequest | null>(null);
  const [spectrum, setSpectrum] = useState<SpectrumScale>(null);
  const root = useRef<HTMLDivElement>(null);
  useWaveEdit(editing, root, () => {
    stopEdit();
    toast({ text: t("edit.boundsDiscarded") });
  }, text => toast({ text }));
  // 编辑框（段 / 提示 / 区段标签）与右键菜单（03 §3.5.4：波形右键与选区操作栏同源，另含“设为开始 / 设为结束”）
  const [annTarget, setAnnTarget] = useState<AnnTarget | null>(null);
  const tlMenu = useContextMenu("timeline-menu");
  const segMenu = useContextMenu("segment-menu");

  const setPage = useApp((st) => st.setPage);
  const openSample = (id: string) => void navigate({ page: "library", id });
  const pick = useContextMenu("derived-pick");
  const setLibraryScope = useApp((st) => st.setLibraryScope);
  const derivedItems = (list: Derived[]): MenuItems => [
    // 在采样库里列出这个原片的全部派生采样：查找栏出现临时“原片：…”块（UI_PLAN §2.3、L16）
    { id: "in-library", label: t("sources.derivedInLibrary", { n: derived.length }), run: () => { setLibraryScope({ sourceId: row.id, name: displayName(row) }); setPage("library"); } },
    "-",
    ...list.map((d) => ({ id: d.id, label: t("sources.derivedItem", { name: d.name, at: clock(d.start) }), run: () => openSample(d.id) })),
  ];

  // 段与提示的菜单：台本行、画内字幕、时间线上的段 / 提示右键共用（场景 F）
  const cur = asset ? { id: asset.id, label: trackName } : undefined;
  const short = (x: string) => {
    const v = x.replace(/\n/g, " ");
    return v.length > 18 ? `${v.slice(0, 18)}…` : v;
  };
  const fail = (e: unknown) => showFailure(e);
  const undoable = (text: string) => toast({ text, action: { label: t("common.undo"), run: () => void undo() } });
  const removeSeg = (g: TextSegment) =>
    call("edits.apply", { batch: { label: { code: "segment-delete", args: {} }, ops: [{ entity: "segment", id: g.id, version: g.version, fields: { deleted: true } }] } }).then(
      () => undoable(g.usedBy ? t("seg.deletedUsed", { n: g.usedBy }) : t("seg.deleted")),
      fail,
    );
  const removeHint = (h: SfxHint) =>
    call("edits.apply", { batch: { label: { code: "hint-delete", args: {} }, ops: [{ entity: "sfx_hint", id: h.id, version: h.version, fields: { deleted: true } }] } }).then(
      () => undoable(t("hint.deleted")),
      fail,
    );
  const mergeNext = (g: TextSegment, next: TextSegment) => call("segments.merge", { ids: [g.id, next.id] }).then(() => undoable(t("seg.merged")), fail);
  const segItems = (g: TextSegment, at: { x: number; y: number }, tt: number | null): MenuEntry[] => {
    const i = segs.findIndex((x) => x.id === g.id);
    const next = i >= 0 ? segs[i + 1] : undefined;
    const splitAt = tt != null && tt > g.start + 0.02 && tt < g.end - 0.02 ? tt : (g.start + g.end) / 2;
    return [
      { id: `seg-clip:${g.id}`, label: t("seg.menu.clip"), disabled: editing, run: () => setClipFrom({ from: { kind: "segments", sourceId: row.id, ids: [g.id] }, at }) },
      { id: `seg-speech:${g.id}`, label: t("seg.menu.speech"), run: () => requestSpeech({ entry: "segments", ids: [g.id], currentAsset: cur }) },
      { id: `seg-edit:${g.id}`, label: t("seg.menu.edit"), disabled: editing, run: () => setAnnTarget({ mode: "edit-segment", seg: g }) },
      { id: `seg-split:${g.id}`, label: t("seg.menu.split"), disabled: editing || g.end - g.start < 0.05, run: () => setAnnTarget({ mode: "split-segment", seg: g, at: splitAt }) },
      { id: `seg-merge:${g.id}`, label: t("seg.menu.mergeNext"), disabled: editing || !next, run: () => void (next && mergeNext(g, next)) },
      { id: `seg-delete:${g.id}`, label: g.usedBy ? t("seg.menu.deleteUsed", { n: g.usedBy }) : t("seg.menu.delete"), danger: true, disabled: editing, run: () => void removeSeg(g) },
    ];
  };
  const hintItems = (h: SfxHint, at: { x: number; y: number }): MenuEntry[] => [
    { id: `hint-clip:${h.id}`, label: t("hint.menu.clip"), disabled: editing, run: () => setClipFrom({ from: { kind: "hints", sourceId: row.id, ids: [h.id] }, at }) },
    { id: `hint-edit:${h.id}`, label: t("hint.menu.edit"), disabled: editing, run: () => setAnnTarget({ mode: "edit-hint", hint: h }) },
    { id: `hint-delete:${h.id}`, label: t("hint.menu.delete"), danger: true, disabled: editing, run: () => void removeHint(h) },
  ];
  /** 命中的段与提示：只有一个时动作直接列出（菜单头写明是哪一个），多个时各一个子菜单 */
  const objectMenu = (gs: TextSegment[], hs: SfxHint[], at: { x: number; y: number }, tt: number | null): { head?: string; items: MenuItems } => {
    if (gs.length + hs.length === 1)
      return gs.length
        ? { head: t("seg.menu.head", { text: short(gs[0]!.text) }), items: segItems(gs[0]!, at, tt) }
        : { head: t("hint.menu.head", { text: short(hs[0]!.text) }), items: hintItems(hs[0]!, at) };
    return {
      items: [
        ...gs.map((g) => ({ id: `seg:${g.id}`, label: t("seg.menu.sub", { text: short(g.text) }), items: segItems(g, at, tt) })),
        ...hs.map((h) => ({ id: `hint:${h.id}`, label: t("hint.menu.sub", { text: short(h.text) }), items: hintItems(h, at) })),
      ],
    };
  };
  // 一键「导入到文本层」：按默认选项直接导入（OP/ED 有错时不登记 OP/ED，提示去逐对确认）
  const quickImport = async () => {
    try {
      const r = await call("subtitles.importDefault", { sourceId: row.id });
      const n = { segments: r.created.segments, hints: r.created.hints, oped: r.created.oped };
      if (r.opedErrors) toast({ text: t("subimport.quickDoneOpedError", n), action: { label: t("subimport.quickOpedConfirm"), run: props.onImportSubtitles } });
      else undoable(t("subimport.quickDone", n));
    } catch (e) {
      fail(e);
    }
  };
  return (
    <section
      className={s.viewer}
      ref={root}
      tabIndex={0}
      onKeyDown={onKey}
      data-testid="source-viewer"
      data-compact={compact || undefined}
      data-asset={asset?.id}
      data-highlight={highlight ?? undefined}
      aria-label={displayName(row)}
    >
      {/* 原片播放器的画布整个窗口只有一个（preload 用 data-otto-video 找到它） */}
      <div className={s.stageRow}>
        <SplitPane
          testId="stage-splitter"
          label={t("sources.stageSplitter")}
          ratio={props.stageSplit}
          onRatio={props.onStageSplit}
          min={STAGE_SPLIT.min}
          max={STAGE_SPLIT.max}
          left={
            <div className={s.preview}>
              <ViewerHeader.Consumer>{header => header}</ViewerHeader.Consumer>
              <div className={s.video} data-audio-only={!hasVideo || !!openError || undefined} onClick={() => root.current?.focus()} onDoubleClick={playPause}>
                {/* 原片播放器的画布：整个窗口只有一个（preload 用 data-otto-video 找到它） */}
                <canvas data-otto-video="" style={{ display: hasVideo && !openError ? "block" : "none" }} />
                {openError ? (
                  <div className={s.audioOnly} data-testid="video-error">
                    <TriangleAlert size={26} strokeWidth={1.4} />
                    {t("sources.cannotOpen")}
                  </div>
                ) : null}
                {!hasVideo && !openError && row.has_picture ? <BoundPicture sourceId={row.id} /> : null}
                {!hasVideo && !openError && !row.has_picture ? (
                  <div className={s.audioOnly}>
                    <AudioLines size={28} strokeWidth={1.3} />
                    {t("sources.audioOnly")}
                  </div>
                ) : null}
                {/* 画面内字幕（规格 03 §3.4：纯文本画在画面内部底部，不执行样式指令） */}
                {subtitleNow ? (
                  <div
                    className={s.videoSub}
                    lang="ja"
                    data-testid="video-subtitle"
                    data-user-data=""
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const p = playhead();
                      const gs = p == null ? [] : segs.filter((a) => p >= a.start && p < a.end).slice(0, 5);
                      if (gs.length) segMenu.open(e, objectMenu(gs, [], { x: e.clientX, y: e.clientY }, p));
                    }}
                  >
                    {subtitleNow}
                  </div>
                ) : null}
                {/* 画面控制条（规格 03 §3.4：播放/暂停、时间、静音；音源名） */}
                <div className={s.videoBar} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                  <Button size="sm" variant="flat" icon={playing ? <Pause /> : <Play />} onPress={playPause} aria-label={playing ? t("player.pause") : t("player.play")} />
                  <span className="num mono" data-testid="video-time">
                    {clock(playhead(), 2)}
                  </span>
                  <span className={s.grow} />
                  <span className={s.videoTrack} data-user-data="">
                    {t("sources.sourceIs", { track: trackName })}
                  </span>
                  <Button
                    size="sm"
                    variant="flat"
                    icon={muted ? <VolumeX /> : <Volume2 />}
                    onPress={() => {
                      window.otto.player.setMuted(!muted);
                      setMuted(!muted);
                    }}
                    aria-label={muted ? t("player.unmute") : t("player.mute")}
                    aria-pressed={muted}
                    data-testid="mute"
                  />
                </div>
              </div>
            </div>
          }
          right={quality ? (
            <SubtitleQuality
              file={(a, b) => selectionFile(Math.max(cov[0], a), Math.min(cov[1], b))}
              key={row.id}
              sourceId={row.id}
              duration={duration}
              loaded={openError || loaded !== asset?.id ? null : loaded}
              mixes={assets.filter((a) => a.origin === "stream" && a.isFullTrack).map((a) => ({ id: a.id, label: t("qc.mix", { name: assetLabel(a) }) }))}
              name={(id) => {
                const a = assets.find((item) => item.id === id);
                return a && assetLabel(a);
              }}
              onClose={() => setQuality(false)}
              onMenu={(id, at) => {
                const g = segs.find((seg) => seg.id === id);
                if (g) segMenu.open({ clientX: at.x, clientY: at.y }, objectMenu([g], [], at, null));
              }}
              onLocate={(g, aid, play) => {
                if (aid && !assets.some((a) => a.id === aid)) return outOfCover();
                if (aid && aid !== asset?.id && blockWaveSwitch()) return;
                if (aid) setAssetSel(aid);
                setSel({ a: g.start, b: g.end });
                pendingZoom.current = { a: g.start, b: g.end, zoom: true, track: aid, play };
                setZoomNonce((n) => n + 1);
              }}
              onPlay={(a, b) => {
                const from = Math.max(cov[0], a), to = Math.min(cov[1], b);
                if (from >= to) return outOfCover();
                playBounded(from, to);
              }}
            />
          ) : (
            <Transcript
              file={selectionFile}
              onQuality={() => setQuality(true)}
              sourceId={row.id}
              segs={segs}
              opeds={opeds}
              playhead={playhead()}
              sel={sel}
              hasSubtitleFile={!!row.subtitle_path}
              canQuickImport={!!row.subtitle_path && !segs.length}
              onImport={props.onImportSubtitles}
              onQuickImport={() => void quickImport()}
              onMenu={(g, at) => segMenu.open({ clientX: at.x, clientY: at.y }, objectMenu([g], [], at, null))}
              onSelect={(a, b, mode) => {
                // 单击 = 选区设为该段并跳到开头（不播放）；Shift 单击 = 扩展到该段
                if (mode === "extend" && sel) setSel({ a: Math.min(sel.a, a), b: Math.max(sel.b, b) });
                else {
                  setSel({ a, b });
                  window.otto.player.seek(a);
                }
                root.current?.focus({ preventScroll: true });
              }}
              onJump={(a, b) => {
                setSel({ a, b });
                window.otto.player.seek(a);
              }}
              onPlay={(a, b) => {
                setSel({ a, b });
                if (!covers(a, b)) return outOfCover();
                playBounded(a, b);
              }}
            />
          )}
        />
      </div>

      <WaveCard
        testId="timeline-card"
        title={
          <Select
            value={asset?.id ?? ""}
            onChange={(v) => setAssetSel(v)}
            label={t("sources.audioSource")}
            prefix={t("sources.audioSource")}
            options={sourceOptions.map((a) => ({ id: a.id, label: assetLabel(a), group: a.isFullTrack ? undefined : t("sources.partialHere") }))}
            isDisabled={editing}
            testId="audio-source"
          />
        }
        headExtra={
          <>
          <Button size="sm" variant="flat" icon={<Plus />} isDisabled={editing || addingTrack} onPress={() => void addTrack()} data-testid="source-add-track">
            {t(addingTrack ? "sources.checkingTrack" : "sources.addTrack")}
          </Button>
          <PhonemeGroups disabled={editing} range={selLocal && asset ? { assetId: asset.id, sourceId: row.id, start: selLocal.a, end: selLocal.b } : null} />
          <Button size="sm" variant="flat" icon={<Pencil />} isDisabled={!baseOverlay || editing || overlayId === "ph"} onPress={startEdit} data-testid="edit-bounds">
            {baseOverlay ? t("edit.button", { layer: t(`layers.${overlayId}`) }) : t("edit.buttonNone")}
          </Button>
          </>
        }
        fitLabel={t("sources.fit")}
        fitTip={t("sources.fitTip")}
        onFit={() => tl.current?.fit()}
        onZoomSel={() => sel && tl.current?.zoomTo(sel.a, sel.b)}
        zoomSelDisabled={!sel}
        spectrum={spectrum}
        onSpectrum={setSpectrum}
        spectrumTestId="timeline-spectrum"
        headTail={
          <>
              <Menu
                head={t("sources.derivedHead", { n: derived.length })}
                items={
                  derived.length > DERIVED_MENU_MAX
                    ? [...derivedItems(derived.slice(0, DERIVED_MENU_MAX)), "-", { id: "more", label: t("sources.derivedMore", { n: derived.length - DERIVED_MENU_MAX }), disabled: true }]
                    : derivedItems(derived)
                }
                placement="bottom end"
                testId="derived-menu"
                trigger={
                  <Button size="sm" variant="flat" isDisabled={!derived.length} data-testid="derived-button">
                    {t("sources.derivedN", { n: derived.length })}
                  </Button>
                }
              />
              <Tip content={t("sources.timelineHelp")}>
                <Button variant="flat" size="sm" icon={<Info />} aria-label={t("sources.timelineHelpLabel")} />
              </Tip>
          </>
        }
        error={openError ? <span data-testid="open-error">{openError}</span> : trackReady && sel && !selLocal
          ? <span data-testid="outside-track">{t("sources.outOfCoverage", { a: clock(cov[0]), b: clock(cov[1]) })}</span> : null}
        bar={
          editing ? (
            <WaveEditBar
              title={impact.notice || t("edit.editing", { layer: t(`layers.${overlayId}`) })}
              onDiscard={() => {
                stopEdit();
                toast({ text: t("edit.boundsDiscarded") });
              }}
              onSave={() => void saveEdit()}
              saveLabel={t("edit.saveBounds")}
              testId="edit-bar"
              discardTestId="edit-discard"
              saveTestId="edit-save"
            >
              {focusBand ? (
                <>
                  <WaveEditName>{focusBand.label}</WaveEditName>
                  <TimeField value={focusBand.a} onCommit={commitEdge("a")} label={t("sources.selStart")} testId="edit-start" />
                  <span className={s.arrow}>→</span>
                  <TimeField value={focusBand.b} onCommit={commitEdge("b")} label={t("sources.selEnd")} testId="edit-end" />
                </>
              ) : (
                <WaveEditHint>{t(overlayId === "sub" ? "edit.segmentHint" : "edit.hint")}</WaveEditHint>
              )}
            </WaveEditBar>
          ) : (
            <WaveLayers<LayerId>
              testId="layer-bar"
              overlay={{ value: overlayId, onChange: setOverlayId, options: LAYER_IDS.map((id) => ({ id, isDisabled: editing, label: t(`layers.${id}`) })) }}
              lanes={(["sub", "hint", "seg", "ph", "derived"] as const).map((id) => ({
                id,
                label: t(`layers.${id}`),
                checked: laneIds.has(id),
                isDisabled: overlayId === (id as LayerId),
                onChange: (on: boolean) => setLaneIds((x) => toggleSet(x, id, on)),
              }))}
              hint={t("layers.help")}
            />
          )
        }
        timeline={
          <Timeline
            spectrum={spectrum}
            ref={tl}
            overlay={overlay}
            lanes={lanes}
            onLaneDoubleClick={(id) => !editing && id !== "derived" && setOverlayId(id as LayerId)}
            editing={editing}
            independentEdges={overlayId === "sub"}
            editFocus={editFocus}
            onEditBands={setEditBands}
            onEditFocus={setEditFocus}
            onContextMenu={(tt, hits, at) => {
              const ids = [...new Set([...hits.overlay, ...(hits.lane?.bands ?? [])].map((b) => b.id ?? ""))];
              const hit = <T extends { id: string }>(prefix: string, list: T[]) =>
                ids
                  .filter((x) => x.startsWith(prefix))
                  .map((x) => list.find((o) => `${prefix}${o.id}` === x))
                  .filter((o): o is T => !!o)
                  .slice(0, 5);
              const gs = hit("segment:", segs);
              const hs = hit("hint:", hints);
              const tgs = hit("tag:", rtags);
              const obj = gs.length + hs.length ? objectMenu(gs, hs, { x: at.clientX, y: at.clientY }, tt) : null;
              const derivedHits = hits.lane?.id === "derived" ? hits.lane.bands.slice(0, 5) : [];
              const setEdge = (side: "a" | "b") => {
                const a = side === "a" ? tt : (sel?.a ?? 0);
                const b = side === "b" ? tt : (sel?.b ?? duration);
                if (b > a) setSel({ a, b });
              };
              tlMenu.open(at, {
                head: obj?.head ? `${t("sources.atTime", { t: clock(tt) })} · ${obj.head}` : t("sources.atTime", { t: clock(tt) }),
                items: [
                  { id: "in", label: t("sources.setStart"), shortcut: "I", run: () => setEdge("a") },
                  { id: "out", label: t("sources.setEnd"), shortcut: "O", run: () => setEdge("b") },
                  "-",
                  { id: "clip", label: t("clip.menu"), disabled: !selLocal || !asset || editing, run: () => setClipOpen(true) },
                  { id: "flatten", label: t("flatten.menuSel"), disabled: !selLocal || !asset || editing, run: () => flattenSel() },
                  { id: "reimport", label: t("reimport.action"), disabled: !selLocal || !asset, run: () => asset && selLocal && setReimport({ assetId: asset.id, start: selLocal.a }) },
                  { id: "wav", label: t("sources.exportWav"), disabled: !selLocal || !asset, run: () => void exportWav() },
                  { id: "video", label: t("video.selection"), disabled: !selLocal || !asset, run: () => void exportVideo() },
                  "-",
                  { id: "add-seg", label: t("seg.menu.add"), disabled: !sel || editing, run: () => sel && setAnnTarget({ mode: "create-segment", sourceId: row.id, start: sel.a, end: sel.b }) },
                  { id: "add-hint", label: t("hint.menu.add"), disabled: !sel || editing, run: () => sel && setAnnTarget({ mode: "create-hint", sourceId: row.id, start: sel.a, end: sel.b }) },
                  { id: "tag", label: t("ann.createMenu"), disabled: !sel || editing, run: () => sel && setAnnTarget({ mode: "create-tag", sourceId: row.id, start: sel.a, end: sel.b }) },
                  ...(obj ? (["-", ...obj.items] as MenuItems) : []),
                  ...(tgs.length
                    ? (["-", ...tgs.map((g) => ({
                        id: `tag:${g.id}`,
                        label: t("ann.editTagMenu", { name: g.label || g.tags.join(" ") }),
                        disabled: editing,
                        run: () => setAnnTarget({ mode: "edit-tag", tag: g, shift: g.scope === "asset" ? offset : 0 }),
                      }))] as MenuItems)
                    : []),
                  ...derivedHits.map((b) => ({ id: `smp:${b.id}`, label: t("sources.openSample", { name: b.label }), run: () => openSample(b.id!) })),
                ],
              });
            }}
            onBandPress={(laneId, bands, at) => {
              if (laneId !== "derived") return false;
              if (bands.length === 1) openSample(bands[0]!.id!);
              else pick.open(at, { head: t("sources.derivedPick", { n: bands.length }), items: derivedItems(bands.map((b) => derived.find((d) => d.id === b.id)!)) });
              return true;
            }}
            assetId={asset?.id ?? null}
            viewKey={row.id}
            duration={duration}
            offset={offset}
            assetDuration={asset?.duration ?? duration}
            playhead={playhead}
            playing={playing}
            selection={sel}
            onSelection={setSel}
            onSeek={(tt) => {
              window.otto.player.seek(tt);
              root.current?.focus();
            }}
            onPlayFrom={(tt) => {
              window.otto.player.seek(tt);
              window.otto.player.play();
            }}
            onDragOut={selLocal ? exportSelection : undefined}
          />
        }
        play={
          <Button variant="flat" icon={playing ? <Pause /> : <Play />} onPress={playPause} data-testid="play-pause">
            {playing ? t("player.pause") : t("wave.cursor")}
          </Button>
        }
        selection={
          <WaveSelection a={sel?.a ?? null} b={sel?.b ?? null} onCommit={commitSel} isDisabled={!sel} testId="readout" startTestId="sel-start" endTestId="sel-end"
            play={<AudioButton file={selectionFile(sel?.a ?? 0, sel?.b ?? 0)} variant="flat" icon={<SquarePlay />} onPress={() => playSel(false)} isDisabled={!selLocal} data-testid="play-selection">
              {t("player.selection")}
            </AudioButton>}
            loop={<AudioButton file={selectionFile(sel?.a ?? 0, sel?.b ?? 0)} variant="flat" icon={<Repeat />} onPress={() => playSel(true)} isDisabled={!selLocal} aria-label={t("player.loop")} title={t("player.loop")} />}
          />
        }
        process={
          <WaveProcess
            clip={
              <>
                <ClipPanel assetId={asset?.id ?? null} track={trackName} sel={selLocal} isOpen={clipOpen} onOpenChange={setClipOpen} />
                {clipFrom ? (
                  <ClipPanel
                    from={clipFrom.from}
                    at={clipFrom.at}
                    assetId={asset?.id ?? null}
                    track={trackName}
                    sel={null}
                    isOpen
                    onOpenChange={(o) => !o && setClipFrom(null)}
                    currentAsset={cur ?? null}
                    // 看片时逐句建：留在原片页，提示里可以打开
                    afterSave={(id, name) => toast({ text: t("clip.savedHere", { name }), action: { label: t("clip.open"), run: () => openSample(id) } })}
                  />
                ) : null}
              </>
            }
            onFlatten={flattenSel}
            flattenDisabled={!selLocal || !asset || editing}
            onSeparate={() => asset && (!sel || selLocal) && props.onSeparate({ assetId: asset.id, trackLabel: trackName, duration: asset.duration, selection: selLocal, scope: selLocal ? "sel" : "full" })}
            separateDisabled={!asset || (!!sel && !selLocal)}
            onReimport={() => asset && selLocal && setReimport({ assetId: asset.id, start: selLocal.a })}
            reimportDisabled={!sel || !selLocal || !asset}
            exportHead={sel ? t("sources.selectionIs", { a: clock(sel.a), b: clock(sel.b) }) : undefined}
            exportItems={[
              { id: "wav", label: t("sources.exportWav"), run: () => void exportWav() },
              { id: "video", label: t("video.selection"), run: () => void exportVideo() },
            ]}
            exportDisabled={!selLocal || !asset || exporting}
            testIds={{ flatten: "flatten", separate: "separate", reimport: "reimport", export: "export-menu" }}
          />
        }
        actionsTail={voiceSourcePage ? <>
          <Button size="sm" isDisabled={!selLocal || !asset} onPress={() => {
            if (!selLocal || !asset) return;
            const app = useApp.getState();
            app.setVoiceSourceRange({ page: voiceSourcePage, manual: {
              assetId: asset.id, sourceVersion: asset.version, start: selLocal.a, end: selLocal.b,
            } });
            app.setVoiceSourcePage(null);
            app.setPage("voices");
          }} data-testid="send-range-to-voice-library">{t("voices.useSourceSelection")}</Button>
          <Button size="sm" variant="flat" onPress={() => {
            useApp.getState().setVoiceSourcePage(null);
            useApp.getState().setPage("voices");
          }}>{t("common.cancel")}</Button>
        </> : <WaveHint>{t("sources.dragHint")}</WaveHint>}
      >
        {pick.node}
        {tlMenu.node}
        <ReimportDialog req={reimport} onClose={() => setReimport(null)} />
        {segMenu.node}
      </WaveCard>
      <AnnotationDialog target={annTarget} duration={duration} onClose={() => setAnnTarget(null)} />
    </section>
  );
}

/** 没有视频流、但绑定了画面（同名图片 / 动图 / 视频，规格 12）：画面区显示它的静帧（同步视频的播放随阶段 9） */
function BoundPicture(props: { sourceId: string }) {
  const url = useThumb("source", props.sourceId, "poster");
  return url ? <img className={s.boundPicture} src={url} alt="" draggable={false} data-testid="bound-picture" /> : null;
}
