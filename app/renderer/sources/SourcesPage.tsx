import { useUiPreference } from "../api/useUiPreference";
import { blockWaveSwitch } from "../state/waveEdit";
import { usePageChanges } from "../api/pageRead";
import { openSource, useSourceChecked } from "../state/navigation";
// 原片页（UI_PLAN §4）：左边按作品分组的原片列表（可收起），右边查看器（画面、台本、时间线、动作条）。
// 界面状态（当前原片、展开的作品组、列表是否收起）记在 ui_state 里，重启恢复（规格 03 §3.1）。
import { Clapperboard, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { showFailure, call, useCoreEvent, useGeneration } from "../api/core";
import type { SourceRoot, SourceRow, WorkFolder } from "../api/types";
import { Button } from "../components/Button";
import { EmptyState } from "../components/Controls";
import { Menu, type MenuSpec } from "../components/Menu";
import { TopSlot } from "../shell/TopSlot";
import { SplitPane } from "../components/SplitPane";
import { t } from "../i18n";
import { useCommands } from "../state/commands";
import { useApp } from "../state/store";
import { type PaletteSection, fromMenu } from "../components/CommandPalette";
import { DeleteDialog, InputSettingsDialog, RelocateDialog, ReplaceMediaDialog, pickReplacement, type ReplacementRequest } from "./SourceDialogs";
import { SourceList } from "./SourceList";
import { displayName, displayTitle } from "./rowInfo";
import { STAGE_SPLIT, SourceViewer, ViewerHeader } from "./SourceViewer";

/** 原素材列表与右侧之间的分隔条：列表占的比例（原来固定 300 像素） */
const LIST_SPLIT = { min: 0.14, max: 0.45, initial: 0.22 };
import { SubtitleBatchSheet, SubtitleImportSheet } from "./SubtitleImportSheet";
import { type IdentifyResult, OpedDialog, identifyText } from "./OpedDialog";
import { SeparatedVocalDialog } from "./SeparatedVocalDialog";
import { TracksDialog } from "./TracksDialog";
import { MatchPicturesDialog, VisualDialog, type VisualTarget } from "./VisualDialog";
import { ReleasedViewer } from "./ReleasedViewer";
import { ImportDialog, type ImportResult } from "../shell/ImportDialog";
import { PrepPanel } from "./PrepPanel";
import { WorkSettingsDialog } from "./WorkSettingsDialog";
import { WorkTypeDialog } from "./WorkTypeDialog";
import { useUndo } from "../shell/useUndo";
import s from "./Sources.module.css";
import { TranslationSheet } from "./TranslationSheet";
import { SubtitleClearDialog } from "./SubtitleClearDialog";

export function SourcesPage() {
  const ready = useApp((st) => st.core.state === "ready");
  const page = useApp((st) => st.page);
  const toast = useApp((st) => st.toast);
  const requestSpeech = useApp((st) => st.requestSpeech);
  const requestNewSamples = useApp((st) => st.requestNewSamples);
  // 原片页当前查看的轨：建采样、语音分析可以选“当前轨”
  const viewerAsset = useApp((st) => st.viewerAsset);
  const curFor = (id: string) => (viewerAsset && viewerAsset.sourceId === id ? { id: viewerAsset.id, label: viewerAsset.label } : undefined);
  const [rows, setRows] = useState<SourceRow[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [listHidden, setListHidden] = useState(false);
  // 分隔条（所有者 2026-11-05）：原素材列表占的比例、视频占查看器上半部的比例；拖完 300 毫秒记住
  const [listSplit, setListSplit] = useState(LIST_SPLIT.initial);
  const [stageSplit, setStageSplit] = useState(STAGE_SPLIT.initial);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  useSourceChecked(checked);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  const [translationSources, setTranslationSources] = useState<SourceRow[]>([]);
  const [clearIds, setClearIds] = useState<string[] | null>(null);
  const [separatedFor, setSeparatedFor] = useState<string[] | null>(null);
  const [importFor, setImportFor] = useState<SourceRow | null>(null);
  const [batchImport, setBatchImport] = useState<SourceRow[]>([]);
  const [tracksFor, setTracksFor] = useState<SourceRow | null>(null);
  const setSepInput = useApp((st) => st.requestSeparation);
  const [opedFor, setOpedFor] = useState<{ row: SourceRow; initial: IdentifyResult | null } | null>(null);
  const [drop, setDrop] = useState(false);
  const [restored, setRestored] = useState(false);

  // 原片文件夹与作品文件夹（阶段 3.13）
  const [roots, setRoots] = useState<SourceRoot[]>([]);
  const [works, setWorks] = useState<WorkFolder[]>([]);
  const [workSettingsFor, setWorkSettingsFor] = useState<WorkFolder | null>(null);
  const nextList = useGeneration(ready);
  const reload = useCallback(async () => {
    const current = nextList();
    const [r, rs, ws] = await Promise.all([call("sources.list"), call("roots.list"), call("works.list")]);
    if (current()) {
      setRows(r);
      setRoots(rs);
      setWorks(ws);
    }
    return r;
  }, [nextList]);
  const refresh = useCallback(() => { void reload().catch(showFailure); }, [reload]);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    void (async () => {
      const r = await reload();
      if (!live) return;
      const ui = await call("ui.get", { page: "sources" });
      if (!live) return;
      if (!useApp.getState().sourceJump && typeof ui.current === "string" && r.some((x) => x.id === ui.current)) setCurrent(ui.current);
      if (Array.isArray(ui.expanded)) setExpanded(ui.expanded as string[]);
      if (typeof ui.listHidden === "boolean") setListHidden(ui.listHidden);
      if (typeof ui.listSplit === "number") setListSplit(ui.listSplit);
      if (typeof ui.stageSplit === "number") setStageSplit(ui.stageSplit);
      setRestored(true);
    })().catch(error => { if (live) showFailure(error); });
    return () => { live = false; setRestored(false); };
  }, [ready, reload]);

  useUiPreference("sources", "current", current, restored);
  useUiPreference("sources", "expanded", expanded, restored);
  useUiPreference("sources", "listHidden", listHidden, restored);
  useUiPreference("sources", "listSplit", listSplit, restored, 300);
  useUiPreference("sources", "stageSplit", stageSplit, restored, 300);

  // 「返回原片」：打开该原片（区间由查看器接手）
  const jump = useApp((st) => st.sourceJump);
  const setSourceJump = useApp((st) => st.setSourceJump);
  // ⌘F：聚焦原素材列表的搜索框（作品、素材标识、文件名，以及全部原素材的台词）；列表收起时先展开
  const focusSearch = () => {
    setListHidden(false);
    setTimeout(() => document.querySelector<HTMLInputElement>('[data-testid="sources-search"]')?.focus(), 0);
  };
  useEffect(() => {
    if (page !== "sources") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        focusSearch();
      }
    };
    // 捕获阶段：焦点在输入框里（输入框会截住按键）也能用
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [page]);
  useEffect(() => {
    if (!jump || !rows) return;
    const row = rows.find((r) => r.id === jump.sourceId);
    if (!row) return;
    setCurrent(row.id);
    if (row.media_state === "released") setSourceJump(null);
    setExpanded((e) => (e.includes(row.work) ? e : [...e, row.work]));
  }, [jump, rows, setSourceJump]);

  const refreshTick = useApp((st) => st.refreshTick);
  useEffect(() => {
    if (refreshTick && ready) refresh();
  }, [refreshTick, ready, refresh]);

  // 跨页定位保留勾选，只剔除已从资料库删除的项目。
  useEffect(() => {
    if (!rows) return;
    setChecked((prev) => {
      if (!prev.size) return prev;
      const ids = new Set(rows.map((r) => r.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [rows]);

  // 原片列表是本页的资料：别处改了（撤销、编辑）就刷新这一页
  usePageChanges("sources", (d) => {
    const c = d;
    if (c.source || c.work_folder) refresh();
  });
  // 扫描原片文件夹完成（启动时 /「重新扫描」）：提示结果；有新原片时可以一键为它们建立全长采样
  useCoreEvent("sources.scanned", (d) => {
    const r = d as { new: number; moved: number; missing: number; newIds: string[]; byWork: Array<[string, number]>; offline: string[] };
    refresh();
    if (r.offline.length) toast({ text: t("roots.offlineToast", { list: r.offline.join(t("settings.subtitle.speakerSep")) }), tone: "error" });
    if (!r.new && !r.moved) return;
    const parts: string[] = [];
    if (r.new)
      parts.push(
        t("roots.scanNew", { n: r.new }) +
          t("roots.scanByWork", { list: r.byWork.slice(0, 4).map(([w, n]) => `${w || t("sources.noWork")} ${n}`).join(t("settings.subtitle.speakerSep")) }),
      );
    if (r.moved) parts.push(t("roots.scanMoved", { n: r.moved }));
    if (r.missing) parts.push(t("roots.scanMissing", { n: r.missing }));
    toast({
      text: t("roots.scanDone", { list: parts.join(t("settings.subtitle.speakerSep")) }),
      action: r.newIds.length ? { label: t("roots.wholeForNew"), run: () => requestNewSamples({ kind: "whole", sourceIds: r.newIds }) } : undefined,
    });
  });
  const rescan = async () => {
    try {
      await call("sources.rescan");
      toast({ text: t("roots.scanning") });
    } catch (e) {
      showFailure(e);
    }
  };
  /** 批量「原混音设为人声与默认人声轨」：已有默认人声轨的不动；整批一次修改、可撤销 */
  const originalAsVocal = async (ids: string[]) => {
    try {
      const r = await call("tracks.originalAsVocal", { sourceIds: ids });
      toast({
        text: t("tracks.originalVocalDone", { n: r.applied, m: r.skipped }),
        action: r.edit_id ? { label: t("common.undo"), run: () => void undo() } : undefined,
      });
      await reload();
    } catch (e) {
      showFailure(e);
    }
  };
  // 组头（作品）菜单：所有组都可以批量改输入设置；文件夹管理的作品还可单独改文件夹设置。
  const groupMenu = (work: string): MenuSpec | null => {
    const members = (rows ?? []).filter((r) => r.work === work);
    if (!members.length) return null;
    const folder = works.find((w) => w.name === work && members.some((m) => m.root_id === w.rootId));
    return {
      head: t("menu.on", { name: work || t("sources.noWork") }),
      items: [
        ...(folder ? [{ id: "work-settings", label: t("workSettings.menu"), run: () => setWorkSettingsFor(folder) }] : []),
        { id: "separate", label: t("sep.menuFullN", { n: members.length }), run: () => void separateMany(members.map((m) => m.id)) },
        { id: "separated-vocal", label: t("tracks.separatedMenu", { n: members.length }), run: () => setSeparatedFor(members.map((m) => m.id)) },
        { id: "original-vocal", label: t("tracks.originalVocalN", { n: members.length }), run: () => void originalAsVocal(members.map((m) => m.id)) },
        "-",
        { id: "subimport", label: t("roots.groupSubimport", { n: members.length }), run: () => setBatchImport(members) },
        { id: "translations", label: t("translations.menu"), run: () => setTranslationSources(members) },
        { id: "newsamples-segments", label: t("newsamples.menu.segments"), run: () => requestNewSamples({ kind: "segments", sourceIds: members.map((m) => m.id) }) },
        { id: "newsamples-hints", label: t("newsamples.menu.hints"), run: () => requestNewSamples({ kind: "hints", sourceIds: members.map((m) => m.id) }) },
        { id: "whole", label: t("roots.groupWhole", { n: members.length }), run: () => requestNewSamples({ kind: "whole", sourceIds: members.map((m) => m.id) }) },
        { id: "speakers", label: t("seg.regenerateMenu"), run: () => void regenerateSpeakersMany(members.map((m) => m.id)) },
        "-",
        { id: "work-type", label: t("workType.menuN", { n: members.length }), run: () => setWorkTypeFor(members) },
        { id: "check", label: t("roots.groupCheck"), run: () => setChecked(new Set(members.map((m) => m.id))) },
        ...(folder ? (["-", { id: "reveal", label: t("roots.reveal"), run: () => void window.otto.files.reveal(folder.path) }] as const) : []),
      ],
    };
  };

  const open = (id: string) => {
    if (blockWaveSwitch()) return;
    setCurrent(id);
    const row = rows?.find((r) => r.id === id);
    if (row && !expanded.includes(row.work)) setExpanded((e) => [...e, row.work]);
  };

  // 添加原片 = 导入框（与采样库共用，所有者 2026-10-07）：这里进来「直接建立全长采样」默认不勾
  const [importPaths, setImportPaths] = useState<string[] | null>(null);
  const [workTypeFor, setWorkTypeFor] = useState<SourceRow[] | null>(null);
  const onImported = async (r: ImportResult) => {
    const list = await reload();
    const first = r.sourceIds[0];
    if (!first || blockWaveSwitch()) return;
    const row = list.find((x) => x.id === first);
    setCurrent(first);
    if (row && !expanded.includes(row.work)) setExpanded((e) => [...e, row.work]);
    setSettingsFor(first); // 只为第一个新原片弹「作品与输入设置」（规格 03 §3.5.3）
  };
  const pickAndAdd = async () => {
    const paths = await window.otto.files.pick("import");
    if (paths.length) setImportPaths(paths);
  };
  const workspace = useApp((st) => st.hello?.workspace);
  const undo = useUndo();
  // 整片分离：输入 = 该原片的分析音轨（整轨资产）
  const separateFull = async (r: SourceRow) => {
    const list = await call("assets.listForSource", { sourceId: r.id });
    const a = list.find((x) => x.origin === "stream" && x.stream_ordinal === r.default_audio_stream) ?? list.find((x) => x.origin === "stream");
    if (!a) return;
    setSepInput({ assetId: a.id, trackLabel: t("sources.trackN", { n: (a.stream_ordinal ?? 0) + 1 }), duration: a.duration, selection: null, scope: "full" });
  };
  // 批量整片分离（所有者 2026-11-03）：每个原素材用它的默认音轨；没有音频的跳过
  const separateMany = async (ids: string[]) => {
    const all = rows ?? [];
    const found = await Promise.all(
      ids.map(async (id) => {
        const r = all.find((x) => x.id === id);
        const list = await call("assets.listForSource", { sourceId: id });
        return list.find((x) => x.origin === "stream" && x.stream_ordinal === r?.default_audio_stream) ?? list.find((x) => x.origin === "stream");
      }),
    );
    const jobs = found.flatMap((a) => (a ? [{ assetId: a.id }] : []));
    if (!jobs.length) return toast({ text: t("sep.batchNoAudio"), tone: "error" });
    setSepInput({ assetId: jobs[0]!.assetId, trackLabel: "", duration: 0, selection: null, scope: "full", batch: { kind: "sources", n: jobs.length, jobs } });
  };
  const regenerateSpeakersMany = async (ids: string[]) => {
    try {
      const res = await call("segments.regenerateSpeakersMany", { sourceIds: ids });
      toast({ text: t("seg.regeneratedMany", { n: res.changed, m: ids.length }), action: res.changed ? { label: t("common.undo"), run: () => void undo() } : undefined });
      await reload();
    } catch (e) {
      showFailure(e);
    }
  };
  // 从字幕识别 OP/ED（规格 05 §5.6.1）：没有错误直接登记；有错误就打开 OP/ED 弹窗逐对确认
  const identifyOne = async (r: SourceRow) => {
    try {
      const res = await call("oped.identify", { sourceId: r.id });
      if (res.errors.length) setOpedFor({ row: r, initial: res });
      toast({ text: identifyText(res), tone: res.errors.length ? "error" : "info", action: res.applied ? { label: t("common.undo"), run: () => void undo() } : undefined });
    } catch (e) {
      showFailure(e);
    }
  };
  // 按当前规则重新生成说话人（所有者 2026-10-09 保留的事后重做入口）：只动字幕来源、未受保护、说话人没被手改过的段
  const regenerateSpeakers = async (r: SourceRow) => {
    try {
      const res = await call("segments.regenerateSpeakers", { sourceId: r.id });
      toast({ text: t("seg.regenerated", { n: res.changed }), action: res.changed ? { label: t("common.undo"), run: () => void undo() } : undefined });
    } catch (e) {
      showFailure(e);
    }
  };
  const identifyMany = async (ids: string[]) => {
    const res = await call("oped.identifyMany", { sourceIds: ids });
    const ok = res.filter((x): x is IdentifyResult => "pairs" in x);
    const applied = ok.reduce((a, x) => a + x.applied, 0);
    const withErrors = ok.filter((x) => x.errors.length).length;
    const skipped = res.length - ok.length;
    toast({ text: t("oped.batchDone", { n: res.length, applied, errors: withErrors, skipped }), tone: withErrors ? "error" : "info" });
  };
  // 打开库目录：工作区的素材库（导出、生成的文件都在这里）
  const openLibrary = async () => {
    if (workspace) await window.otto.files.reveal(`${workspace}/Library`);
  };

  const [visualFor, setVisualFor] = useState<VisualTarget | null>(null);
  const [matchFor, setMatchFor] = useState<string[] | null>(null);
  const [relocateFor, setRelocateFor] = useState<{ ids: string[]; folder: string } | null>(null);
  const [replaceFor, setReplaceFor] = useState<ReplacementRequest | null>(null);
  const relocate = async (id: string) => {
    const [path] = await window.otto.files.pick("media-one");
    if (!path) return;
    try {
      const r = await call("sources.relocate", { id, path });
      await reload();
      toast({ text: r.streamsChanged ? t("sources.relocatedChanged") : t("sources.relocated"), tone: r.streamsChanged ? "error" : "info" });
    } catch (e) {
      showFailure(e);
    }
  };

  const onDeleted = (ids: string[]) => {
    setDeleteIds(null);
    setChecked(new Set());
    setCurrent(id => id && ids.includes(id) ? null : id);
    refresh();
  };

  const currentRow = rows?.find((r) => r.id === current) ?? null;

  // 单个原片的菜单：列表右键、行末 ⋯、查看器 ⋯ 共用（UI_PLAN §4、§8）；多个 = 已勾选集
  const sourceMenu = (r: SourceRow, ids: string[], multi: boolean): MenuSpec =>
    multi
      ? {
          head: t("menu.checkedN", { n: ids.length }),
          items: [
            { id: "separate", label: t("sep.menuFullN", { n: ids.length }), run: () => void separateMany(ids) },
            { id: "separated-vocal", label: t("tracks.separatedMenu", { n: ids.length }), run: () => setSeparatedFor(ids) },
            { id: "original-vocal", label: t("tracks.originalVocalN", { n: ids.length }), run: () => void originalAsVocal(ids) },
            "-",
            { id: "subimport", label: t("subimport.menu"), run: () => setBatchImport((rows ?? []).filter((x) => ids.includes(x.id))) },
            { id: "translations", label: t("translations.menu"), run: () => setTranslationSources((rows ?? []).filter((x) => ids.includes(x.id))) },
            { id: "subclear", label: t("subclear.menu"), run: () => setClearIds(ids) },
            { id: "newsamples-segments", label: t("newsamples.menu.segments"), run: () => requestNewSamples({ kind: "segments", sourceIds: ids }) },
            { id: "newsamples-hints", label: t("newsamples.menu.hints"), run: () => requestNewSamples({ kind: "hints", sourceIds: ids }) },
            { id: "whole", label: t("whole.menuN", { n: ids.length }), run: () => requestNewSamples({ kind: "whole", sourceIds: ids }) },
            "-",
            { id: "oped-identify", label: t("oped.menuIdentify"), run: () => void identifyMany(ids) },
            { id: "speakers", label: t("seg.regenerateMenu"), run: () => void regenerateSpeakersMany(ids) },
            { id: "speech", label: t("speech.menu"), run: () => requestSpeech({ entry: "source", ids }) },
            "-",
            { id: "work-type", label: t("workType.menuN", { n: ids.length }), run: () => setWorkTypeFor((rows ?? []).filter((x) => ids.includes(x.id))) },
            { id: "match-pictures", label: t("visual.matchMenu", { n: ids.length }), run: () => setMatchFor(ids) },
            {
              id: "relocate-many",
              label: t("relocate.menu", { n: ids.length }),
              run: async () => {
                const [folder] = await window.otto.files.pick("folder");
                if (folder) setRelocateFor({ ids, folder });
              },
            },
            "-",
            { id: "delete", label: t("sources.delete"), danger: true, run: () => setDeleteIds(ids) },
          ],
        }
      : {
          head: t("menu.on", { name: displayName(r) }),
          items: [
            { id: "separate", label: t("sep.menuFull"), run: () => void separateFull(r) },
            { id: "tracks", label: t("tracks.menu"), run: () => setTracksFor(r) },
            { id: "subimport", label: t("subimport.menu"), run: () => setImportFor(r) },
            { id: "translations", label: t("translations.menu"), run: () => setTranslationSources([r]) },
            { id: "subclear", label: t("subclear.menu"), disabled: !r.counts?.hasMarkers, run: () => setClearIds([r.id]) },
            { id: "newsamples-segments", label: t("newsamples.menu.segments"), run: () => requestNewSamples({ kind: "segments", sourceId: r.id, currentAsset: curFor(r.id) }) },
            { id: "newsamples-hints", label: t("newsamples.menu.hints"), run: () => requestNewSamples({ kind: "hints", sourceId: r.id, currentAsset: curFor(r.id) }) },
            { id: "whole", label: t("whole.menu"), run: () => requestNewSamples({ kind: "whole", sourceIds: [r.id] }) },
            "-",
            { id: "oped-identify", label: t("oped.menuIdentify"), disabled: !r.subtitle_path, run: () => void identifyOne(r) },
            { id: "oped", label: t("oped.menu"), run: () => setOpedFor({ row: r, initial: null }) },
            { id: "speakers", label: t("seg.regenerateMenu"), run: () => void regenerateSpeakers(r) },
            { id: "speech", label: t("speech.menu"), run: () => requestSpeech({ entry: "source", ids: [r.id], currentAsset: curFor(r.id) }) },
            "-",
            { id: "settings", label: t("sources.settings"), run: () => setSettingsFor(r.id) },
            { id: "visual", label: t("visual.menu"), run: () => setVisualFor({ ownerType: "source", id: r.id, name: displayName(r) }) },
            { id: "relocate", label: t("sources.relocate"), run: () => void relocate(r.id) },
            { id: "replace-media", label: t("sources.replaceMedia"), run: () => void pickReplacement(r.id, setReplaceFor) },
            "-",
            { id: "reveal", label: t("sources.reveal"), run: () => void window.otto.files.reveal(r.path) },
            { id: "library", label: t("sources.openLibrary"), run: () => void openLibrary() },
            "-",
            { id: "delete", label: t("sources.delete"), danger: true, shortcut: "⌫", run: () => setDeleteIds([r.id]) },
          ],
        };

  // 命令面板（⌘K）：作用对象 = 已勾选的原片，没有勾选就是当前原片（菜单与右键同一份）；再加“添加原片…”
  useCommands("sources", "sources", () => {
    const out: PaletteSection[] = [];
    if (checked.size) {
      const ids = [...checked];
      const spec = sourceMenu(currentRow ?? (rows ?? []).find((x) => x.id === ids[0])!, ids, true);
      out.push({ id: "sources-target", title: spec.head ?? "", items: fromMenu("sources-target", spec.head ?? "", spec.items) });
    } else if (currentRow) {
      const title = t("cmd.currentSource", { name: displayName(currentRow) });
      out.push({ id: "sources-target", title, items: fromMenu("sources-target", title, sourceMenu(currentRow, [currentRow.id], false).items) });
    }
    const g = t("nav.sources");
    out.push({
      id: "sources",
      title: g,
      items: [
        { key: "sources/add", label: t("cmd.addSources"), group: g, run: () => void pickAndAdd() },
        { key: "sources/search-lines", label: t("cmd.searchLines"), group: g, shortcut: "⌘F", run: focusSearch },
      ],
    });
    return out;
  });

  const toggleLabel = t(listHidden ? "sources.showList" : "sources.hideList");
  const header = currentRow ? (
    <div className={s.viewerHeader} data-testid="source-header">
      <span className={s.topName} title={currentRow.path} data-user-data="">
        {displayTitle(currentRow)}
      </span>
      <PrepPanel
        source={currentRow}
        onAction={(a) => {
          if (a === "subimport") setImportFor(currentRow);
          else if (a === "separate") void separateFull(currentRow);
          else if (a === "tracks") setTracksFor(currentRow);
          else if (a === "oped") setOpedFor({ row: currentRow, initial: null });
          else if (a === "speech") requestSpeech({ entry: "source", ids: [currentRow.id], currentAsset: curFor(currentRow.id) });
          else if (a === "candidates") setSettingsFor(currentRow.id);
        }}
      />
      <Menu
        {...sourceMenu(currentRow, [currentRow.id], false)}
        trigger={<Button variant="flat" size="sm" icon={<MoreHorizontal />} aria-label={t("menu.more")} data-testid="viewer-menu" />}
      />
    </div>
  ) : null;
  // 左侧勾选、折叠分组时，右侧台本和时间线不需要跟着重绘。
  const viewer = useMemo(() => {
    if (!currentRow) return null;
    if (currentRow.media_state === "released") return <ReleasedViewer row={currentRow} />;
    return (
      <SourceViewer
        row={currentRow}
        onImportSubtitles={() => setImportFor(currentRow)}
        onSeparate={setSepInput}
        stageSplit={stageSplit}
        onStageSplit={setStageSplit}
      />
    );
  }, [currentRow, setSepInput, stageSplit]);
  const main = viewer ?? (
    <EmptyState
      icon={<Clapperboard />}
      title={rows && rows.length ? t("sources.pick.title") : t("sources.empty.title")}
      body={rows && rows.length ? t("sources.pick.body") : t("sources.empty.body")}
      actions={
        <Button variant="primary" icon={<Plus />} onPress={() => void pickAndAdd()} data-testid="sources-add-empty">
          {t("import.title")}
        </Button>
      }
    />
  );

  return (
    <div
      className={s.page}
      data-testid="page-sources"
      data-list-hidden={listHidden || undefined}
      data-drop={drop || undefined}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDrop(true);
        }
      }}
      onDragLeave={() => setDrop(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrop(false);
        const paths = [...e.dataTransfer.files].map((f) => window.otto.files.pathOf(f)).filter(Boolean);
        if (paths.length) setImportPaths(paths);
      }}
    >
      <SplitPane
        leftHidden={listHidden}
        testId="list-splitter"
        label={t("sources.listSplitter")}
        ratio={listSplit}
        onRatio={setListSplit}
        min={LIST_SPLIT.min}
        max={LIST_SPLIT.max}
        left={
          <SourceList
            rows={rows ?? []}
            current={current}
            expanded={expanded}
            checked={checked}
            onOpen={open}
            onToggleGroup={(w, o) => setExpanded((e) => ((o ?? !e.includes(w)) ? (e.includes(w) ? e : [...e, w]) : e.filter((x) => x !== w)))}
            onChecked={setChecked}
            onAdd={() => void pickAndAdd()}
            onRescan={roots.length ? () => void rescan() : null}
            menu={sourceMenu}
            groupMenu={groupMenu}
            onDelete={setDeleteIds}
            onJumpLine={(h) => void openSource({ sourceId: h.sourceId, a: h.start, b: h.end, zoom: false })}
            onImportMany={setBatchImport}
          />
        }
        right={
          <ViewerHeader.Provider value={header}>
            {currentRow?.media_state === "released" ? <div className={s.preview}>{header}{main}</div> : main}
          </ViewerHeader.Provider>
        }
      />
      <TopSlot page="sources">
        <Button
          variant="flat"
          size="sm"
          icon={listHidden ? <PanelLeftOpen /> : <PanelLeftClose />}
          onPress={() => setListHidden((v) => !v)}
          title={toggleLabel}
          data-testid="list-toggle"
        />
      </TopSlot>
      <TracksDialog source={tracksFor} onClose={() => setTracksFor(null)} />
      <VisualDialog target={visualFor} onClose={() => setVisualFor(null)} onDone={refresh} />
      <MatchPicturesDialog ids={matchFor} onClose={() => setMatchFor(null)} onDone={refresh} />
      <RelocateDialog req={relocateFor} rows={rows ?? []} onClose={() => setRelocateFor(null)} onDone={refresh} />
      <ReplaceMediaDialog request={replaceFor} onClose={() => setReplaceFor(null)} />
      <OpedDialog source={opedFor?.row ?? null} initial={opedFor?.initial ?? null} canPreview={opedFor?.row.id === current} onClose={() => setOpedFor(null)} />
      <SubtitleImportSheet source={importFor} onClose={() => setImportFor(null)} onDone={refresh} />
      <SubtitleBatchSheet sources={batchImport} onClose={() => setBatchImport([])} onDone={refresh} />
      {translationSources.length > 0 && <TranslationSheet sources={translationSources} onClose={() => setTranslationSources([])} />}
      <SubtitleClearDialog sourceIds={clearIds} onClose={() => setClearIds(null)} />
      <SeparatedVocalDialog sourceIds={separatedFor} onClose={() => setSeparatedFor(null)} onDone={refresh} />
      <ImportDialog paths={importPaths} defaultWhole={false} defaultNature="unclassified" onClose={() => setImportPaths(null)} onImported={(r) => void onImported(r).catch(showFailure)} />
      {workTypeFor ? <WorkTypeDialog rows={workTypeFor} onClose={() => setWorkTypeFor(null)} onDone={refresh} /> : null}
      <InputSettingsDialog
        sourceId={settingsFor}
        onClose={() => setSettingsFor(null)}
        onSaved={refresh}
        onWorkSettings={(rootId, work) => {
          const f = works.find((w) => w.rootId === rootId && w.name === work);
          if (f) {
            setSettingsFor(null);
            setWorkSettingsFor(f);
          }
        }}
      />
      <WorkSettingsDialog
        folder={workSettingsFor}
        onClose={() => setWorkSettingsFor(null)}
        onDone={refresh}
        onRenamed={(from, to) => setExpanded((e) => (e.includes(from) ? [...e.filter((x) => x !== from), to] : e))}
      />
      <DeleteDialog ids={deleteIds} rows={rows ?? []} onClose={() => setDeleteIds(null)} onDeleted={onDeleted} />
    </div>
  );
}
