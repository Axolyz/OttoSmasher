import { navigate, type Position } from "../state/navigation";
import { audioFile } from "../state/audition";
import { AudioButton, type AudioFile } from "../components/AudioButton";
import { Beta } from "../components/Beta";
// 采样库（UI_PLAN §2；阶段 2 最小版 + 阶段 3.0 组件对齐）：顶栏用途切换、查找栏（文字 + ★）、结果头（浏览、分页）与状态行、
// 统一列表（CollectionList：UI_PLAN §6.1 的全部集合规则）、批量条、可拖动的分栏、右侧舞台。
// 本页自己的键（集合区）：Space 试听焦点的原声 · B 试听默认卡拍（近快；单音没有）· 1/2/3/4/0 设性质（焦点，可撤销；改完留在原位，刷新后归位）·
// S 星标 · ⌘F 聚焦查找栏的文字。条件变化清空勾选并提示；翻页保留勾选。
import { ArrowUpRight, Folder, FolderCheck, ChevronDown, ChevronLeft, ChevronRight, Crosshair, MoreHorizontal, Plus, SquareStack, Star } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CoreFailure, call, useCoreEvent } from "../api/core";
import { useThumb } from "../api/thumbs";
import { RhythmGlyph, Sparkline } from "../components/Glyphs";
import type { EffectiveTag, FacetCondition, FacetValues, SampleGlyph, Nature, ResultPage, ResultRow, RhythmPlan, RhythmSound, SampleFilter, SamplePage, SampleRow, SavedFilter, PronunciationParams, ResultHeader } from "../api/types";
import { BatchBar } from "../components/BatchBar";
import { Button } from "../components/Button";
import { CollectionList } from "../components/CollectionList";
import { type ChipItem, Chips, ClosableTabs, EmptyState, Segmented } from "../components/Controls";
import { TextField } from "../components/Fields";
import { Menu, type MenuItems, type MenuSpec, useContextMenu } from "../components/Menu";
import { NATURES, NATURE_KEYS, NatureDot } from "../components/NaturePicker";
import { AnchoredPanel } from "../components/Panel";
import { ConfirmDialog } from "../components/Overlay";
import { SplitPane } from "../components/SplitPane";
import { Thumb } from "../components/Thumb";
import { beginDragOut } from "../dragout";
import { clock, seconds } from "../format";
import { errorText, t } from "../i18n";
import { ImportDialog } from "../shell/ImportDialog";
import { useCommands } from "../state/commands";
import { type PaletteCommand, type PaletteSection, fromMenu } from "../components/CommandPalette";
import { CorpusDialog } from "../tools/CorpusDialog";
import { TopSlot } from "../shell/TopSlot";
import { useUndo } from "../shell/useUndo";
import { exportWords } from "../exportWords";
import { projectTag } from "../state/project";
import { type AuditionVersion, lastSampleAuditionPosition, sampleAuditionPosition, startAudition, stopAudition, useAudition } from "../state/audition";
import { useApp } from "../state/store";
import { PromoteDialog } from "./PromoteDialog";
import { EMPTY_FIND, type FindState, FindBar, ScopeRow, normScope, scopeExpression, scopeSize } from "./FindBar";
import { ManageFiltersDialog, SaveFilterDialog, ScopeExprDialog } from "./FilterDialogs";
import { BatchDialog, type BatchKind } from "./BatchDialogs";
import s from "./Library.module.css";
import { StageRhythm } from "./StageRhythm";
import { StageSpeech } from "./StageSpeech";
import { StageInfo } from "./StageInfo";
import { StagePicture } from "./StagePicture";
import { VideoDialog, type VideoRequest } from "./VideoDialog";
import { IndependDialog } from "./IndependDialog";
import { VisualDialog, type VisualTarget } from "../sources/VisualDialog";
import { InputSettingsDialog, ReplaceMediaDialog, pickReplacement, type ReplacementRequest } from "../sources/SourceDialogs";
import { Composer, searchEntryLabel, type ComposerMode } from "./search/Composer";
import { newPronunciationDraft, pronunciationQuery, PronunciationDetail } from "./search/Pronunciation";
import { HitChips, HitLine, hitDragLabel } from "./search/HitLine";
import { metricFilter, newMetricsDraft, restoreMetricsDraft } from "./search/MetricsComposer";
import { newPitchDraft, pitchBlocks, pitchParams } from "./search/PitchComposer";
import ss from "./search/Search.module.css";
import { newSpeechDraft, speechQuery } from "./search/SpeechComposer";
import { BROWSE, useResults } from "./search/useResults";

const PAGE = 100;
/** 分页（07 §7.1）：一屏一页（默认，按列表高度）或固定 20 / 50 / 100 */
type PageSize = "fit" | 20 | 50 | 100;
const PAGE_SIZES: PageSize[] = ["fit", 20, 50, 100];
type Sort = "created" | "name" | "duration";
const SORTS: Sort[] = ["created", "name", "duration"];
/** 一屏一页时估的行高（缩略图 64 + 上下内边距）；渲染后按实际行高修正 */
const FIT_ROW_HEIGHT = 72;

/** 导出文件名“音轨”段的固定词（随界面语言，规格 12 §12.1） */
const trackWords = exportWords;
type Purpose = "all" | Nature;
const PURPOSES: Purpose[] = ["all", ...NATURES];
const KEY_OF: Record<Nature, string> = { speech: "1", pitched: "2", unpitched: "3", music: "4", unclassified: "0" };
/** 单音（调谐/非调谐）没有卡拍、没有 REAPER 交接（所有者 2026-10-06） */
const isSingle = (n: Nature) => n === "pitched" || n === "unpitched";

/** 列表项：浏览时是采样；固定结果里另带成员（失效的、原片音轨行用占位资料） */
type Item = SampleRow & { _res?: ResultRow; dead?: boolean };

function stubRow(id: string, name: string, assetId: string): SampleRow {
  return {
    id, asset_id: assetId, start: 0, end: 0, duration: 0, name, nature: "unclassified", starred: false, rating: null, language: null, created_via: "manual",
    created_at: "", version: 0, subtitle_candidate: false, source_id: "", asset_origin: "", stream_ordinal: null, work: "", episode: "",
    source_name: "", source_bpm: null, source_path: "", source_start: null, source_end: null, back_asset_id: null, media_state: "available", independent: false, people: [], analysis: "none",
  } as SampleRow;
}

function toItem(r: ResultRow): Item {
  if (r.sample) return { ...r.sample, _res: r, dead: r.state === "deleted" || r.state === "changed" };
  if (r.asset) {
    const label = [r.asset.work, r.asset.episode].filter(Boolean).join(" ") || (r.asset.path.split(/[\\/]/).pop() ?? "");
    return { ...stubRow(`asset:${r.asset.id}`, label, r.asset.id), _res: r };
  }
  return { ...stubRow(r.sampleId ?? `gone:${r.rank}`, t(r.state === "stale" ? "search.row.stale" : "search.row.deleted"), ""), _res: r, dead: true };
}

/** 检索按钮的默认方式随用途（UI_PLAN §2.1）：语音/未分类 → 节奏检索；调谐 → 音高检索；非调谐 → 瞬态筛选 */
const HUNT: Record<string, ComposerMode> = { all: "speech", speech: "speech", unclassified: "speech", pitched: "pitch", unpitched: "transient" };

/** 试听选项：舞台上的临时方案、纯 mora 与声音（所有者 2026-10-08）；列表与右键 = 近快、原节奏、原声 */
interface AuditionOpts {
  sound?: RhythmSound;
  plan?: RhythmPlan;
  mora?: boolean;
  longVowel?: boolean;
}

/** 有效标签的显示（04 §4.2.9 分面）：“人物 京子”“作品 Yuru Yuri”；其他标签原样显示为“#标签”；只有本地标签能在这里删 */
function tagChip(tg: EffectiveTag): ChipItem {
  const value = tg.facet === "other" ? `#${tg.tag}` : tg.tag.slice(tg.tag.indexOf(":") + 1);
  return {
    id: tg.tag,
    k: tg.facet === "other" ? undefined : t(`facet.${tg.facet}`),
    v: value,
    readOnly: tg.provenance !== "local",
    lang: tg.facet === "person" ? "ja" : undefined,
    // 统一的来源小标记（07 §7.4）：本地 / 区段 / 原片 / 自动
    mark: t(`tag.prov.${tg.provenance}`),
    title: tg.tag,
  };
}
/** 标签 → 范围行的分面值（人物取名字；其他分面取冒号后；“其他”= 完整标签） */
function facetValue(tg: EffectiveTag): string {
  return tg.facet === "other" ? tg.tag : tg.tag.slice(tg.tag.indexOf(":") + 1);
}

export function LibraryPage() {
  const ready = useApp((st) => st.core.state === "ready");
  const page = useApp((st) => st.page);
  const toast = useApp((st) => st.toast);
  const requestSpeech = useApp((st) => st.requestSpeech);
  const requestFlatten = useApp((st) => st.requestFlatten);
  const requestSeparation = useApp((st) => st.requestSeparation);
  const openSample = useApp((st) => st.openSample);
  const setOpenSample = useApp((st) => st.setOpenSample);
  const undo = useUndo();
  const [purpose, setPurpose] = useState<Purpose>("all");
  // 检索浮层与固定结果（UI_PLAN §2.1、§2.4）
  const bpm = useApp((st) => st.bpm);
  const tempoParams = bpm == null ? {} : { targetBpm: bpm };
  const [composer, setComposer] = useState<ComposerMode | null>(null);
  const [pronDraft, setPronDraft] = useState(newPronunciationDraft);
  const [speechDraft, setSpeechDraft] = useState(newSpeechDraft);
  const [pitchDraft, setPitchDraft] = useState(newPitchDraft);
  const [metricsDraft, setMetricsDraft] = useState(() => newMetricsDraft("transient"));
  const [loadedResult, setResPage] = useState<ResultPage | null>(null);
  const [focusHit, setFocusHit] = useState<{ id: string; index: number; cut?: number } | null>(null);
  const [pad, setPad] = useState(false);
  const [clipTick, setClipTick] = useState(0);
  const hitMenu = useContextMenu("hit-menu");
  const [importPaths, setImportPaths] = useState<string[] | null>(null);
  const [promoteFor, setPromoteFor] = useState<SampleRow | null>(null);
  const [tagOpen, setTagOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const [drop, setDrop] = useState(false);
  const pickImport = async () => {
    const paths = await window.otto.files.pick("import");
    if (paths.length) setImportPaths(paths);
  };
  // 查找栏 + 范围行（UI_PLAN §2.3）、排序、分页；重启恢复（勾选不恢复）
  const [find, setFind] = useState<FindState>(EMPTY_FIND);
  const currentProject = useApp((st) => st.currentProject);
  const currentTag = projectTag(currentProject);
  const [projectOnly, setProjectOnly] = useState(false);
  const projectFilter = projectOnly ? currentTag : undefined;
  const [sort, setSort] = useState<Sort>("created");
  const [pageSize, setPageSize] = useState<PageSize>("fit");
  const [fitRows, setFitRows] = useState(20);
  const [filters, setFilters] = useState<SavedFilter[]>([]);
  const [facets, setFacets] = useState<FacetValues | null>(null);
  const [filterDialog, setFilterDialog] = useState<"save" | "manage" | "expr" | null>(null);
  const [batch, setBatch] = useState<{ kind: BatchKind; ids: string[] } | null>(null);
  const [visualFor, setVisualFor] = useState<VisualTarget | null>(null);
  const [replaceFor, setReplaceFor] = useState<ReplacementRequest | null>(null);
  const [sourceSettings, setSourceSettings] = useState<string | null>(null);
  const [videoFor, setVideoFor] = useState<VideoRequest | null>(null);
  const [independFor, setIndependFor] = useState<string[] | null>(null);
  const [picWide, setPicWide] = useState(false);
  const plusRef = useRef<HTMLInputElement>(null);
  const sampleGrid = useRef<HTMLDivElement>(null);
  const libraryScope = useApp((st) => st.libraryScope);
  const setLibraryScope = useApp((st) => st.setLibraryScope);
  const limit = pageSize === "fit" ? fitRows : pageSize;
  const [anchor, setAnchor] = useState(0);
  const offset = Math.floor(anchor / limit) * limit;
  const [data, setData] = useState<SamplePage | null>(null);
  /** 列表行的副信息（用途视图）：每次换页 / 刷新后按本页的采样取一次 */
  const [glyphs, setGlyphs] = useState<Record<string, SampleGlyph>>({});
  const [focus, setFocus] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const auditionRequest = useAudition((st) => st.current?.request);
  const playing = auditionRequest?.target.kind === "sample" ? auditionRequest.target.sampleId : null;
  const playingVer = playing != null && auditionRequest ? `${auditionRequest.version}:${auditionRequest.sound}` : null;
  const stageRhythm = useApp((st) => st.stageRhythm);
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  const [focusDetail, setFocusRow] = useState<SampleRow | null>(null);
  const focusRow = focusDetail?.id === focus ? focusDetail : null;
  const [split, setSplit] = useState(0.5);
  const [browseRestored, setBrowseRestored] = useState(false);
  const browseStateRead = useRef(false);

  /** 检索范围 = 当前浏览范围（用途 + 查找栏 + 范围行 + 临时原片块）；单音指标是浏览里的即时筛选，另外加在列表查询上 */
  const scope = useMemo<SampleFilter>(
    () => ({
      natures: purpose === "all" ? undefined : [purpose],
      starred: find.starred,
      ...(projectFilter ? { projectTag: projectFilter } : {}),
      text: find.text.trim(),
      ...(find.legacyExpr ? { expr: find.legacyExpr } : {}),
      tags: scopeSize(find.tags) ? find.tags : undefined,
      sourceId: find.source?.sourceId,
    }),
    [purpose, find.starred, projectFilter, find.text, find.legacyExpr, find.tags, find.source],
  );
  const metrics = useMemo(() => metricFilter(metricsDraft), [metricsDraft]);
  const query = useMemo(() => ({ ...scope, metrics }), [scope, metrics]);
  const queryKey = JSON.stringify(query);

  const browseRequest = useRef(0);
  const load = useCallback(
    async (off: number) => {
      const request = ++browseRequest.current;
      try {
        let r = await call("samples.list", { ...query, sort, offset: off, limit });
        if (request !== browseRequest.current) return;
        const last = Math.max(0, Math.ceil(r.total / limit) - 1) * limit;
        if (off > last) {
          r = await call("samples.list", { ...query, sort, offset: last, limit });
          if (request !== browseRequest.current) return;
          setAnchor(last);
        }
        setData(r);
      } catch (e) {
        if (request === browseRequest.current) toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, sort, limit],
  );
  const browse = useRef({ load, offset });
  browse.current = { load, offset };
  const reloadBrowse = useCallback(() => void browse.current.load(browse.current.offset), []);

  // 保存筛选器与分面的值（范围行「＋」聚焦时刷新计数）
  const loadFilters = useCallback(() => void call("filters.list", {}).then(setFilters, () => {}), []);
  const loadFacets = useCallback(() => void call("tags.facets", {}).then(setFacets, () => {}), []);
  useEffect(() => {
    if (ready) loadFilters();
  }, [ready, loadFilters]);
  useCoreEvent("data.changed", (d) => {
    if ((d as Record<string, string[]>).saved_filter) loadFilters();
  });

  // 分栏比例：重启恢复（UI_PLAN §2）
  useEffect(() => {
    if (!ready || browseRestored) return;
    void call("ui.get", { page: "library" }).then(async (v) => {
      if (typeof v.split === "number") setSplit(v.split);
      const f = v.find as Partial<FindState> & { purpose?: Purpose; sort?: Sort; pageSize?: PageSize; metricsDraft?: unknown; projectOnly?: boolean; expr?: string } | undefined;
      if (f && typeof f === "object") {
        const tags = normScope(f.tags);
        let legacyExpr = f.legacyExpr ?? f.expr?.trim();
        if (legacyExpr) {
          const expr = scopeExpression(tags, legacyExpr);
          // 两个旧字段各自有长度和词项上限。合并超限时保留原查询，等待用户改写。
          const valid = !tags.expr.trim() || await call("tags.checkExpr", { expr }).then((r) => r.ok, () => false);
          if (valid) {
            tags.expr = expr;
            legacyExpr = undefined;
          }
        }
        setFind((current) => ({ ...EMPTY_FIND, source: current.source, text: f.text ?? "", starred: !!f.starred, tags, legacyExpr, preset: f.preset ?? null }));
        setProjectOnly(f.projectOnly === true);
        if (f.purpose && PURPOSES.includes(f.purpose)) setPurpose(f.purpose);
        if (f.sort && SORTS.includes(f.sort)) setSort(f.sort);
        if (f.pageSize && PAGE_SIZES.includes(f.pageSize)) setPageSize(f.pageSize);
        const savedMetrics = restoreMetricsDraft(f.metricsDraft);
        if (savedMetrics) setMetricsDraft(savedMetrics);
      }
      browseStateRead.current = true;
      setBrowseRestored(true);
    }, () => setBrowseRestored(true));
  }, [ready, browseRestored]);
  useEffect(() => {
    if (!browseRestored || !browseStateRead.current) return;
    const id = setTimeout(() => void call("ui.set", { page: "library", key: "split", value: split }), 300);
    return () => clearTimeout(id);
  }, [split, browseRestored]);
  useEffect(() => {
    if (!ready || !browseRestored || !browseStateRead.current) return;
    const { source: _s, legacyExpr, ...keep } = find;
    void call("ui.set", { page: "library", key: "find", value: { ...keep, ...(legacyExpr ? { legacyExpr } : {}), purpose, sort, pageSize, metricsDraft, projectOnly } });
  }, [find, purpose, sort, pageSize, metricsDraft, projectOnly, ready, browseRestored]);

  const refreshTick = useApp((st) => st.refreshTick);
  const libraryVisible = page === "library";
  // 只在真正更换筛选或排序时回第一页。尺寸变化、回到采样库、手动刷新都读当前位置。
  const paging = useRef<{ key: string; sort: Sort } | null>(null);
  useEffect(() => {
    if (!ready || !browseRestored) return;
    const prev = paging.current;
    paging.current = { key: queryKey, sort };
    const changed = !!prev && prev.key !== queryKey;
    if (!prev || changed || prev.sort !== sort) {
      setAnchor(0);
      void load(0);
    } else if (libraryVisible) {
      reloadBrowse();
    }
    // 条件变化清空勾选（UI_PLAN §6.1）；排序、翻页和窗口变化保留勾选。
    if (changed) {
      setChecked((c) => {
        if (c.size) toast({ text: t("library.checkCleared", { n: c.size }) });
        return new Set();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, browseRestored, queryKey, sort, limit, libraryVisible, refreshTick]);

  // 资料变了（任务完成、后台补分析、别处的编辑）：当前页已有的行就地换成最新状态（分析标识、名称、标签……），
  // 不插入、不删除、不重排（P8；所有者 2026-11-05，DECISIONS §13）。新增的采样仍等「刷新浏览列表」。合并 400 毫秒。
  const dataRef = useRef(data);
  dataRef.current = data;
  const patchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useCoreEvent("data.changed", (d) => {
    if (!Object.keys(d as Record<string, string[]>).some((k) => k !== "setting" && k !== "saved_filter")) return;
    if (patchTimer.current) clearTimeout(patchTimer.current);
    patchTimer.current = setTimeout(() => {
      patchTimer.current = null;
      const page0 = dataRef.current;
      if (!page0?.rows.length) return;
      void call("samples.rows", { ids: page0.rows.map((r) => r.id) }).then((fresh) => {
        const byId = new Map(fresh.map((r) => [r.id, r]));
        // 期间整页重读过（换页、换条件、刷新）就不再合并：那份已经是最新的
        setData((cur) => (cur !== page0 ? cur : cur && { ...cur, rows: cur.rows.map((r) => byId.get(r.id) ?? r) }));
      }, () => {});
    }, 400);
  });
  useEffect(() => () => void (patchTimer.current && clearTimeout(patchTimer.current)), []);

  // ⌘F：聚焦查找栏的文字（UI_PLAN §7）
  useEffect(() => {
    if (page !== "library") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        // ⌘F 聚焦查找栏的文字；⌘⇧F 聚焦范围行的「＋」（UI_PLAN §7）
        if (e.shiftKey) plusRef.current?.focus();
        else document.querySelector<HTMLInputElement>('[data-testid="library-search"]')?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page]);

  // 截取、回导、相关采样等只打开详情，保留列表、标签和浏览位置。
  useEffect(() => {
    if (!openSample || !ready) return;
    setFocus(openSample);
    setFocusHit(null);
    setOpenSample(null);
  }, [openSample, ready, setOpenSample]);

  const currentFocus = useRef(focus);
  currentFocus.current = focus;
  const focusRequest = useRef(0);
  const reloadFocus = useCallback(() => {
    const id = currentFocus.current;
    const request = ++focusRequest.current;
    if (!id || id.startsWith("asset:") || id.startsWith("gone:")) return setFocusRow(null);
    void call("samples.get", { id }).then(
      (row) => { if (request === focusRequest.current && id === currentFocus.current) setFocusRow(row); },
      () => { if (request === focusRequest.current && id === currentFocus.current) setFocusRow(null); },
    );
  }, []);
  useEffect(reloadFocus, [focus, reloadFocus]);

  /** 在舞台波形上播放资产的一段（光标处、选区、循环） */
  const playRange = (r: SampleRow, a: number, b: number, loop = false) =>
    startAudition({ target: { kind: "sample", sampleId: r.id, location: { page: "library", id: r.id, range: { a, b } } }, name: r.name }, () => ({ assetId: r.asset_id, start: a, end: b, loop, content: a === r.start && b === r.end ? r.name : undefined }));

  // 固定结果（04 §4.2.10）：恢复不重搜；翻页只读；检索完成 → 新标签并激活、收起浮层
  const [resultPositions, setResultPositions] = useState<Record<string, number>>({});
  const navigationKey = JSON.stringify([page, queryKey, sort, pageSize, anchor, focus, resultPositions]);
  const results = useResults(ready, navigationKey, (r: ResultHeader, activated) => {
    if (activated) setComposer(null);
    if (r.stats) toast({ text: t("search.done", { n: r.stats.samples, m: r.stats.hits }) });
  });
  const { setActive: setResultTab } = results;
  const activeHit = auditionRequest?.target.kind === "hit" ? auditionRequest.target.ref : null;
  const hitPlaying = activeHit?.resultId === results.active ? activeHit : null;
  // 只加临时原片条件。保留用户自己的筛选，并切回浏览以显示新范围。
  useEffect(() => {
    if (!libraryScope || !browseRestored) return;
    setFind((f) => ({ ...f, source: libraryScope }));
    setResultTab(BROWSE);
    setLibraryScope(null);
  }, [libraryScope, browseRestored, setLibraryScope, setResultTab]);
  const inResult = results.active !== BROWSE;
  const resPage = loadedResult?.result.id === results.active ? loadedResult : null;
  const fitBrowse = pageSize === "fit" && !inResult;
  useEffect(() => {
    const grid = sampleGrid.current;
    if (!fitBrowse || !grid) return;
    const measure = () => {
      if (grid.clientHeight) {
        setFitRows(Math.max(1, Math.min(500, Math.floor(grid.clientHeight / FIT_ROW_HEIGHT))));
      }
    };
    let timer: ReturnType<typeof setTimeout>;
    measure();
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, 100);
    });
    observer.observe(grid);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [fitBrowse]);
  const resAnchor = resultPositions[results.active] ?? 0;
  const resOffset = Math.floor(resAnchor / limit) * limit;
  const resultRequest = useRef(0);
  const loadResult = useCallback(async (id: string, off: number) => {
    const request = ++resultRequest.current;
    try {
      const result = await call("results.page", { id, offset: off, limit });
      if (request === resultRequest.current) setResPage(result);
    } catch {
      if (request === resultRequest.current) setResPage(null);
    }
  }, [limit]);
  const currentResult = useRef({ id: results.active, offset: resOffset, load: loadResult });
  currentResult.current = { id: results.active, offset: resOffset, load: loadResult };
  const reloadActiveResult = () => {
    const { id, offset, load } = currentResult.current;
    if (id !== BROWSE) void load(id, offset);
  };
  useEffect(() => {
    ++resultRequest.current;
    if (!inResult) return setResPage(null);
    setFocusHit(null);
    setChecked((c) => {
      if (c.size) toast({ text: t("library.checkCleared", { n: c.size }) });
      return new Set();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results.active, inResult]);
  useEffect(() => {
    if (inResult) void loadResult(results.active, resOffset);
  }, [inResult, loadResult, results.active, resOffset]);
  useCoreEvent("data.changed", (event) => {
    const changes = event as Record<string, string[]>;
    if (changes.translation || changes.setting?.some((key) => key.startsWith("subtitle.translation_"))) {
      reloadBrowse();
      reloadActiveResult();
      if (focus) reloadFocus();
    } else if (changes.segment) {
      reloadActiveResult();
    }
    if (!changes.subtitle_candidates) return;
    reloadBrowse();
    loadFacets();
    reloadActiveResult();
    const retired = new Set(changes.subtitle_candidate_retired ?? []);
    if (retired.size) {
      setChecked((old) => new Set([...old].filter((id) => !retired.has(id))));
      setFocus((id) => id && retired.has(id) ? null : id);
    }
  });
  const items: Item[] = inResult ? (resPage?.rows ?? []).map(toItem) : (data?.rows ?? []);
  const rows = items;
  const glyphKey = items.map((x) => x.id).join(",");
  useEffect(() => {
    const ids = items.filter((x) => !x.dead && !x.id.startsWith("asset:") && !x.id.startsWith("gone:")).map((x) => x.id);
    if (!ready || !ids.length) return setGlyphs({});
    let live = true;
    void call("samples.glyphs", { ids }).then((g) => live && setGlyphs(g), () => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glyphKey, ready, refreshTick]);
  /** 试听一个采样（PB1：原声、卡拍都一步）：原声直接读绑定区间（R22.3）；卡拍与咔哒声先由 Core 渲染（方案按需计算）。
   *  再按一次同一个 = 停止。 */
  const audition = (r: SampleRow, version: AuditionVersion = "original", opts: AuditionOpts = {}) => {
    const sound = opts.sound ?? "voice";
    const key = `${version}:${sound}`;
    if (playing === r.id && playingVer === key) {
      return stopAudition();
    }
    if (version === "stretched" && isSingle(r.nature)) {
      toast({ text: t("error.rhythm-not-for-single-sound") });
      return;
    }
    if (version === "original" && sound === "voice") return playRange(r, r.start, r.end);
    return startAudition({ target: { kind: "sample", sampleId: r.id }, name: r.name, version, sound }, prepareSample(r, version, opts));
  };

  const prepareSample = (r: SampleRow, version: AuditionVersion, opts: AuditionOpts) => async () => {
    const sound = opts.sound ?? "voice";
    if (version === "original" && sound === "voice") return { assetId: r.asset_id, start: r.start, end: r.end, content: r.name };
    if (version === "stretched" && r.nature === "music") return call("music.render", { id: r.id, ...tempoParams });
    const audio = await call("rhythm.render", { id: r.id, version, sound, plan: opts.plan ?? "near_fast", mora: opts.mora ?? false, longVowel: opts.longVowel ?? false });
    return { ...audio, assetStart: version === "original" ? r.start : undefined };
  };

  // 导出与交接（12 §12.1、§12.3）：舞台上的卡拍导出/交接用舞台的临时方案与纯 mora；列表、批量用默认（近快、原节奏）
  const setLastExport = useApp((st) => st.setLastExport);
  const reveal = (path: string, reused = false) => {
    setLastExport([path]);
    toast({
      text: t(reused ? "sources.exportReused" : "sources.exported", { name: path.split(/[\\/]/).pop() ?? path }),
      action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(path) },
    });
  };
  const fail = (e: unknown) => toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
  const exportOriginal = async (ids: string[]) => {
    try {
      const paths = await call("exports.samples", { ids, words: trackWords() });
      if (paths.length === 1) reveal(paths[0]!);
      else if (paths.length) {
        setLastExport(paths);
        toast({ text: t("library.exportedN", { n: paths.length }), action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(paths[0]!) } });
      }
    } catch (e) {
      fail(e);
    }
  };
  const exportStretched = async (ids: string[], opts: AuditionOpts = {}) => {
    const done: string[] = [];
    for (const id of ids) {
      try {
        const r = await call("exports.stretched", { id, words: trackWords(), plan: opts.plan ?? "near_fast", mora: opts.mora ?? false, longVowel: opts.longVowel ?? false, ...tempoParams });
        done.push(r.path);
        if (ids.length === 1) reveal(r.path, r.reused);
      } catch (e) {
        fail(e);
      }
    }
    if (ids.length > 1 && done.length) {
      setLastExport(done);
      toast({ text: t("library.exportedN", { n: done.length }), action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(done[0]!) } });
    }
  };
  /** 批量导出视频片段：原声版，每个一个任务；没有画面的列出来（Q8） */
  const exportVideos = async (ids: string[]) => {
    let queued = 0;
    for (const id of ids) {
      try {
        const r = await call("exports.video", { id, version: "original", words: trackWords() });
        if (r.job) queued++;
      } catch (e) {
        fail(e);
      }
    }
    if (queued) toast({ text: t("video.queuedN", { n: queued }) });
  };
  /** ``kind``：original = 原声 + 音头处的 1 倍速标记；fitted = 原声 + 卡拍拉伸标记（12 §12.3）；不给 = 按设置（⌘C） */
  const copyReaper = async (ids: string[], opts: AuditionOpts = {}, kind?: "original" | "fitted") => {
    const r = await window.otto.reaper.copy({ ids, words: trackWords(), plan: opts.plan ?? "near_fast", mora: opts.mora ?? false, longVowel: opts.longVowel ?? false, kind });
    if (!r.ok) return toast({ text: errorText(r.e), tone: "error" });
    toast({ text: t(r.r.count > 1 ? "reaper.copiedN" : "reaper.copied", { n: r.r.count }) });
  };
  const reaperTemplate = async (ids: string[], opts: AuditionOpts = {}) => {
    try {
      const r = await call("reaper.template", { ids, words: trackWords(), plan: opts.plan ?? "near_fast", mora: opts.mora ?? false, longVowel: opts.longVowel ?? false, kind: "fitted" });
      reveal(r.path);
    } catch (e) {
      fail(e);
    }
  };
  const musicTempoLabel = (r: SampleRow) => r.source_bpm == null ? t("error.music-original-bpm-required")
    : bpm == null ? t("error.music-target-bpm-required")
    : t("music.tempo", { source: r.source_bpm, target: bpm });
  /** 「交接 ▾」与右键里的导出项，按性质选择适用的动作。 */
  const [corpusIds, setCorpusIds] = useState<string[] | null>(null);
  const closeCorpus = useCallback(() => setCorpusIds(null), []);
  const corpusItem = (ids: string[]) => ({ id: "corpus", label: t("voicebank.direct"), run: () => setCorpusIds(ids) });
  const handoffItems = (r: SampleRow, opts: AuditionOpts = {}): MenuItems =>
    r.nature === "music"
      ? [
          { id: "wav", label: t("handoff.wav"), run: () => void exportOriginal([r.id]) },
          corpusItem([r.id]),
          { id: "music-tempo", label: t("music.export", { tempo: musicTempoLabel(r) }), disabled: r.source_bpm == null || bpm == null, run: () => void exportStretched([r.id]) },
          { id: "video", label: t("video.menu"), run: () => setVideoFor({ sample: r, ...opts }) },
        ]
      : isSingle(r.nature)
      ? [
          { id: "wav", label: t("handoff.wav"), run: () => void exportOriginal([r.id]) },
          corpusItem([r.id]),
          { id: "video", label: t("video.menu"), run: () => setVideoFor({ sample: r, ...opts }) },
        ]
      : [
          { id: "wav", label: t("handoff.wav"), run: () => void exportOriginal([r.id]) },
          corpusItem([r.id]),
          { id: "stretched", label: t("handoff.stretchedWav"), run: () => void exportStretched([r.id], opts) },
          { id: "video", label: t("video.menu"), run: () => setVideoFor({ sample: r, ...opts }) },
          "-",
          { id: "reaperOriginal", label: t("handoff.reaperOriginal"), run: () => void copyReaper([r.id], opts, "original") },
          { id: "reaperFitted", label: t("handoff.reaperFitted"), run: () => void copyReaper([r.id], opts, "fitted") },
          { id: "rtt", label: t("handoff.rtt"), run: () => void reaperTemplate([r.id], opts) },
        ];

  const edit = async (ids: string[], fields: Record<string, unknown>, label: string) => {
    const targets = rows.filter((r) => ids.includes(r.id));
    const missing = ids.filter((id) => !targets.some((r) => r.id === id));
    const extra = await Promise.all(missing.map((id) => call("samples.get", { id })));
    const all = [...targets, ...extra];
    try {
      await call("edits.apply", {
        batch: { label: { code: label, args: { n: all.length } }, ops: all.map((r) => ({ entity: "sample", id: r.id, version: r.version, fields })) },
      });
      // 就地更新，不重排（改完该行留在原位，刷新后按新条件归位）
      setData((d) => d && { ...d, rows: d.rows.map((r) => (ids.includes(r.id) ? { ...r, ...fields, version: r.version + 1 } : r)) });
      reloadActiveResult();
      setFocusRow((f) => (f && ids.includes(f.id) ? { ...f, ...fields, version: f.version + 1 } : f));
      reloadFocus();
      toast({ text: t("library.edited", { n: all.length }), action: { label: t("common.undo"), run: () => void undo() } });
    } catch (e) {
      toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
      reloadFocus();
    }
  };

  // 舞台跟着资料变化（撤销、提升、原片属性、文本层的段与区段标签、读到的分析）重读焦点采样；列表不自动重排（P8：底部提示“刷新浏览列表”）
  useCoreEvent("data.changed", (d) => {
    const c = d as Record<string, string[]>;
    if (focus && (c.sample?.includes(focus) || c.measure?.includes(focus) || c.segment || c.range_tag || c.source || c.asset)) {
      reloadFocus();
    }
  });

  const addLocalTag = () => {
    const v = tagDraft.trim();
    if (!v || !focusRow) return;
    const local = (focusRow.tags ?? []).filter((x) => x.provenance === "local").map((x) => x.tag);
    if (!local.includes(v)) void edit([focusRow.id], { local_tags: [...local, v] }, "sample-tags");
    setTagOpen(false);
    setTagDraft("");
  };
  // 舞台标签的菜单（UI_PLAN §3、§8）：加入范围；继承的去来源（07 §7.4：继承标签点一下跳到来源）；本地的移除
  const tagMenu = useContextMenu("tag-menu");
  const tagAt = useRef<{ clientX: number; clientY: number } | null>(null);
  const goSource = (ref: { sourceId: string | null; start?: number; end?: number }) => {
    if (!ref.sourceId) return;
    void navigate({ page: "sources", sourceId: ref.sourceId, a: ref.start ?? 0, b: ref.end ?? 0 });
  };
  const openTagMenu = (r: SampleRow, tg: EffectiveTag) => {
    const at = tagAt.current ?? (() => {
      const b = document.querySelector('[data-testid="stage-tags"]')?.getBoundingClientRect();
      return { clientX: b?.left ?? 0, clientY: b?.bottom ?? 0 };
    })();
    tagAt.current = null;
    tagMenu.open(at, {
      head: t("menu.on", { name: tg.tag }),
      items: [
        {
          id: "to-scope",
          label: t("tag.toScope"),
          run: () =>
            setFind((f) => {
              const v = facetValue(tg);
              const i = f.tags.facets.findIndex((x) => x.facet === tg.facet);
              const facets =
                i < 0
                  ? [...f.tags.facets, { facet: tg.facet as FacetCondition["facet"], values: [v], single: false }]
                  : f.tags.facets.map((x, k) => (k === i && !x.values.includes(v) ? { ...x, values: [...x.values, v] } : x));
              return { ...f, tags: { ...f.tags, facets } };
            }),
        },
        ...(tg.provenance === "local"
          ? [{ id: "remove", label: t("tag.removeLocal"), run: () => void edit([r.id], { local_tags: (r.tags ?? []).filter((x) => x.provenance === "local" && x.tag !== tg.tag).map((x) => x.tag) }, "sample-tags") }]
          : [
              {
                id: "go-source",
                label: t(`tag.goSource.${tg.provenance}`),
                run: () =>
                  void call("tags.ofSamples", { ids: [r.id] }).then((xs) => {
                    const src = xs.find((x) => x.tag === tg.tag)?.sources[0];
                    if (src) goSource(src);
                  }, fail),
              },
            ]),
      ],
    });
  };
  const checkAllMatching = async () => {
    if (!inResult) return setChecked(new Set(await call("samples.ids", query)));
    // 固定结果：全部成员（跨页），失效的不勾
    const ids: string[] = [];
    for (let off = 0; ; off += PAGE) {
      const p = await call("results.page", { id: results.active, offset: off, limit: PAGE });
      ids.push(...p.rows.filter((r) => r.state !== "deleted" && r.state !== "changed" && r.sample && r.sampleId).map((r) => r.sampleId!));
      if (off + PAGE >= p.total) break;
    }
    setChecked(new Set(ids));
  };

  const total = inResult ? (resPage?.total ?? 0) : (data?.total ?? 0);
  const filtered = !!(find.text || find.legacyExpr || find.starred || projectFilter || find.source || scopeSize(find.tags) || purpose !== "all" || metrics);
  /** 「更新」：把范围行写回当前选用的筛选器（可撤销） */
  const updatePreset = async () => {
    const f = filters.find((x) => x.id === find.preset);
    if (!f || find.legacyExpr) return;
    try {
      await call("edits.apply", {
        batch: { label: { code: "filter-update", args: { name: f.name } }, ops: [{ entity: "saved_filter", id: f.id, version: f.version, fields: { conditions: find.tags } }] } as never,
      });
      toast({ text: t("scope.updated", { name: f.name }), action: { label: t("common.undo"), run: () => void undo() } });
    } catch (e) {
      fail(e);
    }
    loadFilters();
  };
  const curOffset = inResult ? resOffset : offset;
  const pages = Math.max(1, Math.ceil(total / limit));
  const pageNo = Math.floor(curOffset / limit) + 1;
  const goto = (p: number) => {
    const off = (Math.max(1, Math.min(pages, p)) - 1) * limit;
    if (inResult) {
      setResultPositions((positions) => ({ ...positions, [results.active]: off }));
      return;
    }
    setAnchor(off);
    void load(off);
  };

  // ---- 检索
  const runSearch = async () => {
    if (composer === "pronunciation") await results.pronounce({ ...pronunciationQuery(pronDraft), scope: { filters: scope } });
    else if (composer === "speech") await results.start(() => call("search.speech", { query: speechQuery(speechDraft), scope }), "speech");
    else if (composer === "pitch")
      await results.start(() => call("search.pitch", { blocks: pitchBlocks(pitchDraft), params: pitchParams(pitchDraft), mode: pitchDraft.mode, scope }), "pitch");
  };
  /** 「再搜一次」：用这个结果当时的条件再搜（生成新标签；范围用当时的快照） */
  const again = async () => {
    const h = resPage?.result;
    if (!h) return;
    const q = h.query as Record<string, unknown>;
    const sc = (h.scope as { scope?: SampleFilter }).scope ?? {};
    if (h.kind === "pronunciation") await results.pronounce(h.query as PronunciationParams);
    else if (h.kind === "speech") await results.start(() => call("search.speech", { query: q as never, scope: sc, bpm: h.stats.bpm }), "speech");
    else await results.start(() => call("search.pitch", { blocks: q.blocks as never, params: q.params as never, mode: q.mode as "samples", scope: sc }), "pitch");
  };
  const resultTitle = (h: ResultHeader) =>
    h.kind === "pronunciation"
      ? t("search.tab.pronunciation", { phones: (h.query as PronunciationParams).phones, n: h.stats.samples })
      : t(h.kind === "speech" ? "search.tab.speech" : "search.tab.pitch", { time: new Date(h.createdAt).toTimeString().slice(0, 5), n: h.stats.samples });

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
      return { assetId: info.assetId, start: Math.max(0, info.start - p), end: Math.min(dur, info.end + p) };
    }
    if (!info.stretch) throw new CoreFailure({ code: "hit-no-stretch", args: {} });
    return call("hits.render", { ...hit, version, sound: "voice" });
  };
  const planFile = (r: ResultRow, i: number): AudioFile => {
    const hit = { ...hitRef(r, i), wholePlan: true };
    const words = trackWords();
    return async (dragOut, e) => {
      if (e?.altKey && (e.metaKey || e.ctrlKey)) return [(await call("reaper.template", { ids: [], hits: [hit], words })).path];
      const version = e?.right || (e?.altKey && e.shiftKey) ? "stretched" : "original";
      return [(await call("hits.export", { ...hit, version, words, dragOut })).path];
    };
  };
  const exportHit = async (r: ResultRow, i: number, version: "original" | "stretched") => {
    try {
      const x = await call("hits.export", { ...hitRef(r, i), version, words: trackWords() });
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
    if (!x.ok) return toast({ text: errorText(x.e), tone: "error" });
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
  const stageRange = stageHit?.pronunciation?.cuts[cutIndex] ?? stageHit;

  const removeConfirmed = async () => {
    if (!deleteIds) return;
    try {
      const r = await call("samples.delete", { ids: deleteIds });
      toast({ text: t("library.deleted", { n: r.deleted }) });
      setChecked((c) => new Set([...c].filter((id) => !deleteIds.includes(id))));
      if (focus && deleteIds.includes(focus)) setFocus(null);
    } catch (e) {
      toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
    } finally {
      setDeleteIds(null);
      reloadBrowse();
      reloadActiveResult();
    }
  };

  // 「返回原素材」（所有者 2026-10-12）：每次都换到采样来自的整轨（沿加工链往上第一条整轨），跳到它的原素材起止，在“采样”车道上突出它
  const backToSource = (r: SampleRow) => {
    if (r.media_state === "released" || r.source_start == null || r.source_end == null) return;
    void navigate({ page: "sources", sourceId: r.source_id, assetId: r.back_asset_id ?? undefined, a: r.source_start, b: r.source_end, highlight: r.id });
  };

  // 菜单（UI_PLAN §6.1、§8）：右键、舞台 ⋯、批量操作 ▾ 共用同一组动作
  const natureItems = (ids: string[]): MenuItems =>
    NATURES.map((n) => ({ id: `nature-${n}`, label: t(`nature.${n}`), shortcut: ids.length === 1 ? KEY_OF[n] : undefined, run: () => void edit(ids, { nature: n }, "sample-nature") }));
  // 批量局部分离（所有者 2026-11-03）：同一条音轨上的采样并成一个任务（模型只加载一次）；每个声部照旧建一个采样
  const separateMany = async (ids: string[]) => {
    const all = await Promise.all(ids.map(async (id) => rows.find((r) => r.id === id) ?? call("samples.get", { id })));
    const byAsset = new Map<string, number[][]>();
    for (const x of all) byAsset.set(x.asset_id, [...(byAsset.get(x.asset_id) ?? []), [x.start, x.end]]);
    const jobs = [...byAsset].map(([assetId, ranges]) => ({ assetId, ranges }));
    requestSeparation({ assetId: jobs[0]!.assetId, trackLabel: "", duration: 0, selection: null, scope: "sel", batch: { kind: "samples", n: ids.length, jobs } });
  };
  const [members, setMembers] = useState<{ tag: string; ids: Set<string> }>();
  const [projectRevision, setProjectRevision] = useState(0);
  useCoreEvent("data.changed", (event) => {
    if (currentTag && (event as Record<string, string[]>).sample) setProjectRevision((n) => n + 1);
  });
  useEffect(() => {
    if (!ready || !currentTag) return;
    let live = true;
    void call("samples.ids", { projectTag: currentTag }).then(
      (ids) => { if (live) setMembers({ tag: currentTag, ids: new Set(ids) }); },
      (e) => { if (live) { setMembers(undefined); toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" }); } },
    );
    return () => { live = false; };
  }, [ready, currentTag, projectRevision, refreshTick, toast]);
  const changeProject = async (ids: string[], remove = false) => {
    if (!currentTag) return;
    try {
      const fields = remove ? { removeTags: [currentTag] } : { addTags: [currentTag] };
      const { batch } = await call("samples.batchEdit", { ids, fields });
      const n = batch.ops.length;
      if (!n) return remove ? undefined : toast({ text: t("project.already") });
      const code = remove ? "batch-tags-remove" : "batch-tags-add";
      await call("edits.apply", { batch: { ...batch, label: { code, args: { n, tag: currentTag } } } });
      toast({ text: t("batch.done", { n }), action: { label: t("common.undo"), run: () => void undo() } });
    } catch (e) {
      toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
    }
  };
  const projectItems = (ids: string[]): MenuItems => currentTag ? [{
    id: "project-add", label: t("project.add"), run: () => changeProject(ids),
  }] : [];
  const projectButton = (r: SampleRow, detail = false) => {
    if (!currentTag) return null;
    const joined = members?.tag === currentTag && members.ids.has(r.id);
    return <span className={detail ? undefined : s.projectButton} data-joined={joined || undefined}>
      <Button variant="flat" size="sm" title={t(joined ? "project.remove" : "project.add")}
        data-testid={detail ? "stage-project" : "row-project"} aria-pressed={joined}
        icon={joined ? <FolderCheck className={s.joined} /> : <Folder />}
        isDisabled={members?.tag !== currentTag} onPress={() => void changeProject([r.id], joined)} />
    </span>;
  };
  const groupItems = (ids: string[]): MenuItems => [
    ...projectItems(ids),
    { id: "tags-add", label: t("library.addTags"), run: () => setBatch({ kind: "tags-add", ids }) },
    { id: "tags-remove", label: t("library.removeTags"), run: () => setBatch({ kind: "tags-remove", ids }) },
    { id: "nature", label: t("library.setNature"), items: natureItems(ids) },
    { id: "star", label: t("library.starOn"), run: () => void edit(ids, { starred: true }, "sample-star") },
    { id: "unstar", label: t("library.starOff"), run: () => void edit(ids, { starred: false }, "sample-star") },
    { id: "edit", label: t("library.editInfo"), run: () => setBatch({ kind: "edit", ids }) },
    { id: "independ", label: t("indep.menuN", { n: ids.length }), run: () => setIndependFor(ids) },
    "-",
    { id: "speech", label: t("speech.menuN", { n: ids.length }), run: () => requestSpeech({ entry: "samples", ids }) },
    { id: "flatten", label: t("flatten.menuN", { n: ids.length }), run: () => requestFlatten({ kind: "batch", ids }) },
    { id: "separate", label: t("sep.menuSamplesN", { n: ids.length }), run: () => void separateMany(ids) },
    "-",
    {
      id: "export",
      label: t("handoff.export"),
      items: [
        corpusItem(ids),
        { id: "wav", label: t("handoff.wavN", { n: ids.length }), run: () => void exportOriginal(ids) },
        { id: "stretched", label: t("handoff.stretchedWavN", { n: ids.length }), run: () => void exportStretched(ids) },
        { id: "video", label: t("video.menuN", { n: ids.length }), run: () => void exportVideos(ids) },
      ],
    },
    {
      id: "reaper",
      label: t("handoff.reaperMenu"),
      items: [
        { id: "reaperOriginal", label: t("handoff.reaperOriginalN", { n: ids.length }), run: () => void copyReaper(ids, {}, "original") },
        { id: "reaperFitted", label: t("handoff.reaperFittedN", { n: ids.length }), run: () => void copyReaper(ids, {}, "fitted") },
        { id: "rtt", label: t("handoff.rttN", { n: ids.length }), run: () => void reaperTemplate(ids) },
      ],
    },
    "-",
    { id: "delete", label: t("library.deleteDots"), danger: true, run: () => setDeleteIds(ids) },
  ];
  /** 舞台上的临时选择（方案、纯 mora）只作用于舞台上的试听与交接（所有者 2026-10-08） */
  const stageOpts = (id: string): AuditionOpts =>
    stageRhythm.sampleId === id ? { plan: stageRhythm.plan, mora: stageRhythm.mora, longVowel: stageRhythm.longVowel } : {};

  const sampleFile = (ids: string[], source: "list" | "stage" | "batch"): AudioFile => {
    const words = trackWords();
    const stage = ids.length === 1 ? stageOpts(ids[0]!) : {};
    return async (dragOut, e) => {
      // Right-drag follows the corresponding audition. Legacy modifier drags keep the stage plan.
      const opts = source === "batch" || (source === "list" && e?.right) ? {} : stage;
      const params = { ids, words, plan: opts.plan ?? "near_fast", mora: opts.mora ?? false, longVowel: opts.longVowel ?? false };
      if (e?.altKey && (e.metaKey || e.ctrlKey)) return [(await call("reaper.template", params)).path];
      const version = e?.right || (e?.altKey && e.shiftKey) ? "stretched" : "original";
      const versions = Object.fromEntries(ids.map((id) => [id, version] as const));
      return call("exports.samples", { ...params, versions, ...tempoParams, dragOut });
    };
  };
  /** ``entry``：舞台的 ⋯ 是“采样详情”入口（拉平默认首元音起 + 交界左），列表右键是其他单个入口（11 §11.2） */
  const sampleMenu = (r: SampleRow, ids: string[], multi: boolean, entry: "detail" | "single" = "single", compact = false): MenuSpec =>
    multi
      ? { head: t("menu.checkedN", { n: ids.length }), items: groupItems(ids) }
      : {
          head: t("menu.on", { name: r.name }),
          items: [
            ...(compact ? [] : [
            { id: "audition", label: t("library.auditionOriginal"), shortcut: "Space", run: () => void audition(r) },
            ...(isSingle(r.nature) ? [] : [{ id: "auditionStretched", label: t(r.nature === "music" ? "music.audition" : "library.auditionStretched"), shortcut: "B", run: () => void audition(r, "stretched") }]),
            "-" as const,
            ...projectItems([r.id]),
            ]),
            { id: "tags-add", label: t("library.addTags"), run: () => setBatch({ kind: "tags-add", ids: [r.id] }) },
            { id: "tags-remove", label: t("library.removeTags"), run: () => setBatch({ kind: "tags-remove", ids: [r.id] }) },
            ...(compact ? [] : [{ id: "nature", label: t("library.setNature"), items: natureItems([r.id]) }]),
            ...(compact ? [] : [{ id: "star", label: r.starred ? t("library.starOff") : t("library.starOn"), shortcut: "S", run: () => void edit([r.id], { starred: !r.starred }, "sample-star") }]),
            { id: "edit", label: t("library.editInfo"), run: () => setBatch({ kind: "edit", ids: [r.id] }) },
            { id: "visual", label: t("visual.menu"), run: () => setVisualFor({ ownerType: "sample", id: r.id, name: r.name }) },
            { id: "independ", label: t("indep.menu"), disabled: r.independent, run: () => setIndependFor([r.id]) },
            "-",
            ...(compact ? [] : [{ id: "back", label: t("library.backToSource"), disabled: r.source_start == null || r.media_state === "released", run: () => backToSource(r) }]),
            { id: "speech", label: t("speech.menu"), run: () => requestSpeech({ entry: "samples", ids: [r.id] }) },
            { id: "flatten", label: t("flatten.menu"), run: () => requestFlatten({ kind: "single", assetId: r.asset_id, start: r.start, end: r.end, entry, sampleId: r.id }) },
            "-",
            ...(compact ? [] : handoffItems(r)),
            ...(entry === "detail" && r.media_state === "available" && r.source_id ? [
              { id: "replace-media", label: t("sources.replaceMedia"), run: () => void pickReplacement(r.source_id, setReplaceFor) },
            ] : []),
            "-",
            { id: "delete", label: t("library.deleteDots"), danger: true, shortcut: "⌫", run: () => setDeleteIds([r.id]) },
          ],
        };

  // 命令面板（⌘K）：作用对象 = 已勾选集，没有勾选就是当前查看的采样（菜单与右键同一份）；再加本页的检索、用途视图、筛选器、导入
  useCommands("library", "library", () => {
    const out: PaletteSection[] = [];
    if (checked.size) {
      const title = t("menu.checkedN", { n: checked.size });
      out.push({ id: "library-target", title, items: fromMenu("library-target", title, groupItems([...checked])) });
    } else if (focusRow) {
      const title = t("cmd.currentSample", { name: focusRow.name });
      out.push({ id: "library-target", title, items: fromMenu("library-target", title, sampleMenu(focusRow, [focusRow.id], false, "detail").items) });
    }
    const g = t("nav.library");
    const items: PaletteCommand[] = [
      ...(["speech", "pronunciation", "pitch", "timbre", "transient"] as const).map((k) => ({
        key: `library/search-${k}`, label: t("cmd.search", { kind: searchEntryLabel(k) }), group: g, run: () => setComposer(k),
      })),
      ...PURPOSES.map((x) => ({
        key: `library/purpose-${x}`, label: t("cmd.purpose", { name: x === "all" ? t("library.all") : t(`nature.${x}`) }), group: g, disabled: purpose === x, run: () => setPurpose(x),
      })),
      { key: "library/starred", label: find.starred ? t("cmd.starredOff") : t("library.starredOnly"), group: g, run: () => setFind((f) => ({ ...f, starred: !f.starred })) },
      ...filters.map((f) => ({
        key: `library/filter-${f.id}`, label: t("cmd.filter", { name: f.name }), group: g, disabled: find.preset === f.id,
        run: () => setFind((x) => ({ ...x, preset: f.id, tags: normScope(f.conditions), legacyExpr: undefined })),
      })),
      { key: "library/scope-clear", label: t("scope.clear"), group: g, disabled: !scopeSize(find.tags), run: () => setFind((f) => ({ ...f, preset: null, tags: EMPTY_FIND.tags, legacyExpr: undefined })) },
      { key: "library/scope-expr", label: t("cmd.scopeExpr"), group: g, run: () => setFilterDialog("expr") },
      { key: "library/scope-save", label: t("scope.saveAsDots"), group: g, disabled: !!find.legacyExpr || !scopeSize(find.tags), run: () => setFilterDialog("save") },
      { key: "library/scope-manage", label: t("scope.manageDots"), group: g, disabled: !filters.length, run: () => setFilterDialog("manage") },
      { key: "library/import", label: t("cmd.import"), group: g, run: () => void pickImport() },
    ];
    out.push({ id: "library", title: g, items });
    return out;
  });

  // ⌘C（所有者 2026-10-08 选丙）：采样库里复制 REAPER 交接——只复制当前采样；哪种按设置「导出」。
  // macOS 上应用菜单的「拷贝」先接走按键、变成页面的 copy 事件；按键直接到页面时（Windows 或没有菜单时）听 keydown。两路去重。
  // 输入框里、或页面上选中了文字时照常复制文字；舞台上的方案与临时纯 mora 只作用于当前采样（勾选集用默认）。
  const lastCopy = useRef(0);
  useEffect(() => {
    if (page !== "library") return;
    const run = (ev: Event): void => {
      const el = document.activeElement as HTMLElement | null;
      if (el?.closest("input, textarea, [contenteditable=true], [role=dialog]") || (window.getSelection()?.toString() ?? "") !== "") return;
      const ids = focusRow ? [focusRow.id] : [];
      if (!ids.length) return;
      ev.preventDefault();
      if (performance.now() - lastCopy.current < 500) return;
      lastCopy.current = performance.now();
      void copyReaper(ids, ids.length === 1 ? stageOpts(ids[0]!) : {});
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "c") run(e);
    };
    document.addEventListener("copy", run);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("copy", run);
      window.removeEventListener("keydown", onKey);
    };
  });

  const onKey = (e: React.KeyboardEvent, it: SampleRow | null): boolean => {
    if (e.metaKey || e.ctrlKey || e.altKey || window.getSelection()?.toString()) return false;
    const ids = it ? [it.id] : [];
    if (e.key === " ") {
      if (it) void audition(it);
      return true;
    }
    if (e.key === "b" || e.key === "B") {
      if (it) void audition(it, "stretched");
      return true;
    }
    if (e.key in NATURE_KEYS) {
      if (ids.length) void edit(ids, { nature: NATURE_KEYS[e.key] }, "sample-nature");
      return true;
    }
    if (e.key === "s" || e.key === "S") {
      if (it) void edit(ids, { starred: !it.starred }, "sample-star");
      return true;
    }
    return false;
  };

  const list = (
    <section className={s.left}>
      <FindBar find={find} setFind={setFind} project={currentTag ? {
        active: projectOnly,
        toggle: () => {
          setProjectOnly((only) => !only);
          setResultTab(BROWSE);
        },
      } : undefined} />
      <ScopeRow
        find={find}
        setFind={setFind}
        filters={filters}
        facets={facets}
        loadFacets={loadFacets}
        onSaveAs={() => setFilterDialog("save")}
        onUpdate={() => void updatePreset()}
        onManage={() => setFilterDialog("manage")}
        onEditExpr={() => setFilterDialog("expr")}
        plusRef={plusRef}
      />
      <div className={s.resultHead}>
        <div className={s.resultTabs}>
          <ClosableTabs
            label={t("search.results")}
            closeLabel={t("search.closeResult")}
            value={results.active}
            onChange={results.setActive}
            onClose={(id) => void results.close(id)}
            items={[
              { id: BROWSE, label: t("library.browse"), count: inResult ? undefined : total, testId: "tab-browse" },
              ...results.tabs.map((h) => ({ id: h.id, label: resultTitle(h), closable: true, testId: "result-tab" })),
            ]}
          />
        </div>
        <Button size="sm" variant="flat" icon={<Plus />} onPress={() => void pickImport()} title={t("import.button")} data-testid="library-import">
          <span className={s.toolbarLabel}>{t("import.button")}</span>
        </Button>
        <span className={ss.hunt}>
          {purpose !== "music" ? (
          <Button
            size="sm"
            variant={composer ? "primary" : "secondary"}
            icon={<Crosshair />}
            title={searchEntryLabel(HUNT[purpose]!, "hunt")}
            onPress={() => setComposer((c) => (c ? null : HUNT[purpose]!))}
            data-testid="hunt-open"
          >
            <span className={s.toolbarLabel}>{t(`search.hunt.${HUNT[purpose]}`)}<Beta feature={HUNT[purpose]!} /></span>
          </Button>
          ) : null}
          <Menu
            head={t("search.kindMenu")}
            items={(["speech", "pronunciation", "pitch", "timbre", "transient"] as const).map((k) => ({ id: k, label: t(`search.kind.${k}`), mark: <Beta feature={k} />, run: () => setComposer(k) }))}
            placement="bottom end"
            trigger={<Button size="sm" variant={composer ? "primary" : "secondary"} icon={<ChevronDown />} aria-label={t("search.kindMenu")} data-testid="hunt" />}
          />
        </span>
        <div className={s.pager} data-testid="library-pager">
          <Button size="sm" variant="flat" icon={<ChevronLeft />} isDisabled={pageNo <= 1} onPress={() => goto(pageNo - 1)} aria-label={t("pager.prev")} />
          <span className="num">
            {pageNo} / {pages}
          </span>
          <Button size="sm" variant="flat" icon={<ChevronRight />} isDisabled={pageNo >= pages} onPress={() => goto(pageNo + 1)} aria-label={t("pager.next")} />
        </div>
      </div>
      <div className={s.status}>
        {inResult && resPage ? (
          <>
            <span data-testid="result-status">
              {t("search.status", { n: resPage.result.stats.samples, m: resPage.result.stats.hits, ms: resPage.result.stats.ms, k: resPage.result.stats.noAnalysis })}
            </span>
            {resPage.result.stats.stale ? <span className={ss.approx}>· {t(resPage.result.kind === "pronunciation" ? "search.statusChanged" : "search.statusStale", { n: resPage.result.stats.stale })}</span> : null}
            {resPage.result.kind === "speech" && resPage.result.stats.bpm != null ? <span>· {t("search.statusBpm", { bpm: resPage.result.stats.bpm })}</span> : null}
            <span className={s.grow} />
            <Button size="sm" variant="flat" onPress={() => void again()} isDisabled={!!results.running} data-testid="search-again">
              {t("search.again")}
            </Button>
          </>
        ) : (
          <>
            <span data-testid="library-total">{t("library.total", { n: total })}</span>
            <span>·</span>
            <Menu
              head={t("library.sortHead")}
              items={[
                ...SORTS.map((k) => ({ id: `sort-${k}`, label: `${sort === k ? "✓ " : ""}${t(`library.sort.${k}`)}`, run: () => setSort(k) })),
                "-",
                ...PAGE_SIZES.map((k) => ({ id: `size-${k}`, label: `${pageSize === k ? "✓ " : ""}${k === "fit" ? t("library.pageFit") : t("library.pageN", { n: k })}`, run: () => setPageSize(k) })),
              ]}
              trigger={
                <Button size="sm" variant="flat" data-testid="library-sort">
                  {t(`library.sort.${sort}`)}
                  <ChevronDown size={12} />
                </Button>
              }
            />
            {metrics ? (
              <>
                <span data-testid="metrics-active">· {t("search.metrics.active", { kind: t(`search.kind.${metrics.mode}`), n: metrics.conditions.length })}</span>
                <Button size="sm" variant="flat" onPress={() => setMetricsDraft(newMetricsDraft(metricsDraft.mode))}>
                  {t("search.metrics.clear")}
                </Button>
              </>
            ) : null}
          </>
        )}
      </div>
      <div className={s.listBox} data-fit={fitBrowse || undefined}>
      <CollectionList<Item> overlayCheck
        label={t("library.listLabel")}
        items={rows}
        textValue={(r) => r.name}
        focus={focus}
        onFocus={setFocus}
        checked={checked}
        onChecked={setChecked}
        onCheckAll={() => void checkAllMatching()}
        onPrimary={(id) => {
          const r = rows.find((x) => x.id === id);
          if (r?._res && (r.dead || !r._res.sample)) return r._res.asset ? locate(r, 0) : toast({ text: t("search.row.deletedKeep") });
          if (r) void audition(r);
        }}
        onDelete={setDeleteIds}
        onKey={onKey}
        menu={(r, target) => (r._res && (r.dead || !r._res.sample) ? null : sampleMenu(r, target.ids, target.multi))}
        checkLabel={(r) => t("library.check", { name: r.name })}
        testId="sample-list"
        listRef={sampleGrid}
        fixedRowHeight={fitBrowse ? FIT_ROW_HEIGHT : undefined}
        rowTestId="sample-row"
        // 行里的试听按钮跟着这些状态变（所有者 2026-10-30：播完按钮停在“停止”，因为行被缓存、没重画）
        renderDeps={[playing, playingVer, hitPlaying, bpm, pad, stageRhythm, currentTag, members]}
        rowData={(r): Record<string, string> => (r._res ? { "data-nature": r.nature, "data-top": "" } : { "data-nature": r.nature })}
        onRowPointerDown={(e, r) => {
          if (!e.altKey || e.button !== 0 || r.dead || (r._res && !r._res.sample)) return;
          const target = e.target as Element;
          if (target.closest("button, input, label, [data-file-drag]")) return;
          const ids = [r.id];
          const firstHit = r._res && resPage?.result.kind === "speech" && (e.shiftKey || e.metaKey || e.ctrlKey);
          const file = firstHit ? planFile(r._res!, 0) : sampleFile(ids, "list");
          beginDragOut(e, () => file(true, e));
        }}
        empty={
          inResult ? (
            resPage && <EmptyState icon={<SquareStack />} title={t("search.emptyResult")} />
          ) : data ? (
            <EmptyState
              icon={<SquareStack />}
              title={t(total || filtered ? "library.noMatch" : "library.empty.title")}
              body={total || filtered ? undefined : t("library.empty.body")}
            />
          ) : null
        }
        renderItem={(r) =>
          r._res && !r._res.sample ? (
            <div className={ss.assetRow}>
              <span className={s.name} data-user-data="">
                {r._res.asset ? r.name : t("search.row.deleted")}
              </span>
              {r._res.asset ? (
                <span className={s.meta}>
                  {r._res.asset.stemName ?? t(`track.origin.${r._res.asset.origin}`)} · {t("search.row.sourceHits")}
                </span>
              ) : (
                <span className={ss.dead}>{t("search.row.deletedKeep")}</span>
              )}
              {r._res.asset ? (
                <HitLine hits={r._res.hits} kind="pitch" start={0} duration={Math.max(...r._res.hits.map((h) => h.end), 1)} focusIndex={null}
                  onLocate={(i) => locate(r, i)} onMenu={(i, e) => openHitMenu(r, i, e)} />
              ) : null}
            </div>
          ) : (
          <>
            <SampleThumb id={r.id} />
            <AudioButton round file={sampleFile([r.id], "list")} playing={playing === r.id}
              onPress={() => void audition(r)}
              secondary={isSingle(r.nature) ? undefined : () => void audition(r, "stretched")}
              aria-label={playing === r.id ? t("library.stop") : t(r.nature === "music" ? "music.auditionBoth" : isSingle(r.nature) ? "library.audition" : "library.auditionBoth")}
              data-testid="sample-play" />
            <div className={s.body} data-nature={r.nature} data-translated={r.translations?.length ? "" : undefined}>
              <div className={s.nameLine}>
                <NatureDot nature={r.nature} />
                <span className={s.name} lang={r.language ?? "ja"} title={r.name} data-user-data="">
                  {r.name}
                </span>
                {r.subtitle_candidate && <span className={s.badge}>{t("library.subtitleShort")}</span>}
                {projectButton(r)}
                <button
                  type="button"
                  className={s.star}
                  data-on={r.starred || undefined}
                  onClick={() => void edit([r.id], { starred: !r.starred }, "sample-star")}
                  aria-label={t("library.star")}
                  aria-pressed={r.starred}
                >
                  <Star size={14} />
                </button>
              </div>
              {r.translations?.length ? (
                <div className={s.translation} title={r.translations.join("\n")} data-user-data="" data-testid="sample-translation">
                  {r.translations.join(" · ")}
                </div>
              ) : null}
              <div className={s.meta}>
                {purpose !== "all" && r.nature !== purpose && !r._res ? (
                  // 用途视图里一步归类后：就地写“已归类为…”，不立即消失（R8.10），刷新或翻页后移出
                  <span className={s.reclass} data-testid="row-reclassified">
                    {t("library.reclassified", { nature: t(`nature.${r.nature}`) })}
                  </span>
                ) : null}
                {r.people.length ? (
                  <span className={s.who} lang="ja" data-user-data="">
                    {r.people.join(t("settings.subtitle.speakerSep"))}
                  </span>
                ) : null}
                <RowExtra r={r} g={glyphs[r.id]} />
                {r.independent && <span className={s.badge}>{t("indep.badge")}</span>}
                <span className={s.src} data-user-data="">
                  {r.source_name} · {clock(r.source_start)}
                </span>
                <span className={`${s.dur} num`}>{t("format.sec", { v: seconds(r.duration) })}</span>
              </div>
              {r._res ? (
                <>
                  {r._res.state !== "ok" ? <span className={ss.dead} data-testid="row-state">{t(`search.row.${r._res.state}`)}</span> : null}
                  <HitLine
                    hits={r._res.hits}
                    kind={resPage?.result.kind ?? "speech"}
                    start={r.start}
                    duration={r.duration}
                    focusIndex={focus === r.id && stageHit ? hitIndex : null}
                    disabled={r._res.state !== "ok"}
                    planFile={resPage?.result.kind === "speech" && r._res.state === "ok" ? (i) => planFile(r._res!, i) : undefined}
                    onLocate={(i) => locate(r, i)}
                    onMenu={(i, e) => openHitMenu(r, i, e)}
                  />
                  {resPage?.result.kind === "speech" && r._res.state === "ok" && r._res.hits[0] ? (
                    <span className={ss.hint} data-testid="hit-row-drag-plan">
                      {r._res.hits.length > 1 ? t("search.hit.dragFirst", { plan: hitDragLabel(r._res.hits[0], r.start) }) : hitDragLabel(r._res.hits[0], r.start)}
                    </span>
                  ) : null}
                  {focus === r.id && r._res.state === "ok" ? (
                    <HitChips
                      hits={r._res.hits}
                      kind={resPage?.result.kind ?? "speech"}
                      start={r.start}
                      focusIndex={focus === r.id && stageHit ? hitIndex : null}
                      playing={hitPlaying?.rank === r._res.rank ? hitPlaying.index : null}
                      pad={pad}
                      onPad={setPad}
                      planFile={resPage?.result.kind === "speech" ? (i) => planFile(r._res!, i) : undefined}
                      file={(i) => (dragOut, e) => audioFile(r.name, prepareHit(hitRef(r._res!, i), e?.right ? "stretched" : "original"))(dragOut)}
                      onPlay={(i, v) => void playHit(r, i, v)}
                      onLocate={(i) => locate(r, i)}
                      onMenu={(i, e) => openHitMenu(r, i, e)}
                    />
                  ) : null}
                </>
              ) : null}
            </div>

          </>
          )
        }
        footer={
          <BatchBar
            count={checked.size}
            file={sampleFile([...checked], "batch")}
            beatFit
            total={total}
            onCheckAll={() => void checkAllMatching()}
            items={groupItems([...checked])}
            onClear={() => setChecked(new Set())}
            testId="library-checked"
          />
        }
      />
      </div>
    </section>
  );

  const stage = (
    <section className={s.stage} data-testid="stage">
      {focusRow ? (
        <>
          <div className={s.stageHead}>
            <AudioButton file={sampleFile([focusRow.id], "stage")} playing={playing === focusRow.id}
              secondary={isSingle(focusRow.nature) ? undefined : () => void audition(focusRow, "stretched", stageOpts(focusRow.id))}
              aria-label={t(focusRow.nature === "music" ? "music.auditionBoth" : isSingle(focusRow.nature) ? "handoff.dragSample" : "library.auditionBoth")} data-testid="stage-drag" onPress={() => void audition(focusRow)} />
            <h2 className={s.stageTitle} lang={focusRow.language ?? "ja"} data-testid="stage-title" data-user-data="">
              {focusRow.name}
            </h2>
            {!focusItem && <span className={s.badge}>{t("library.outsidePage")}</span>}
            {focusRow.subtitle_candidate ? (
              <Button variant="flat" size="sm" onPress={() => void edit([focusRow.id], { candidate_state: 0 }, "sample-keep-candidate")}>
                {t("library.keepSubtitleCandidate")}
              </Button>
            ) : null}
            {projectButton(focusRow, true)}
            <Button
              variant="flat"
              size="sm"
              icon={<Star className={focusRow.starred ? s.starOn : undefined} />}
              onPress={() => void edit([focusRow.id], { starred: !focusRow.starred }, "sample-star")}
              aria-label={t("library.star")}
              aria-pressed={focusRow.starred}
            />
            <Menu
              head={t("handoff.head", { name: focusRow.name })}
              items={handoffItems(focusRow, stageOpts(focusRow.id))}
              placement="bottom end"
              trigger={
                <Button variant="secondary" size="sm" data-testid="stage-handoff">
                  {t("handoff.menu")}
                  <ChevronDown size={13} />
                </Button>
              }
            />
            <Menu {...sampleMenu(focusRow, [focusRow.id], false, "detail", true)} placement="bottom end" trigger={<Button variant="flat" size="sm" icon={<MoreHorizontal />} aria-label={t("menu.more")} />} />
          </div>
          {focusRow.translations?.length ? (
            <div className={s.stageTranslation} data-testid="stage-translation">
              <span className={s.cardTitle}>{t("translations.original")}</span>
              <div data-user-data="">{focusRow.translations.join("\n")}</div>
            </div>
          ) : null}
          <div className={s.stageTop} data-wide={picWide || undefined}>
          <StagePicture
            sampleId={focusRow.id}
            wide={picWide}
            onWide={setPicWide}
            onToggle={() => void audition(focusRow)}
            onBind={() => setVisualFor({ ownerType: "sample", id: focusRow.id, name: focusRow.name })}
          />
          <div className={s.stageTopInfo}>
          <div className={s.stageMeta}>
            <Menu head={t("library.setNature")} items={natureItems([focusRow.id])} trigger={
              <Button variant="flat" size="sm" data-testid="stage-change-nature" icon={<NatureDot nature={focusRow.nature} />}>
                {t(`nature.${focusRow.nature}`)} <ChevronDown size={12} />
              </Button>
            } />
            <span className="num">{t("format.sec", { v: seconds(focusRow.duration) })}</span>
            <span>{t(`library.via.${focusRow.created_via}`)}</span>
            {focusRow.nature === "music" ? (
              <Button size="sm" variant="flat" onPress={() => setSourceSettings(focusRow.source_id)} title={t("sources.originalBpm")} data-testid="stage-music-tempo">
                {musicTempoLabel(focusRow)}
              </Button>
            ) : null}
            <span className={s.sourceLink} data-disabled={focusRow.source_start == null || focusRow.media_state === "released" || undefined}>
            <span className={s.stageSource} data-user-data="" data-testid="stage-source" onClick={() => {
              if (!window.getSelection()?.toString()) backToSource(focusRow);
            }}>
              {focusRow.source_name} · {clock(focusRow.source_start)}
            </span>
            <Button
              size="sm"
              variant="flat"
              icon={<ArrowUpRight />}
              onPress={() => backToSource(focusRow)}
              isDisabled={focusRow.source_start == null || focusRow.media_state === "released"}
              title={focusRow.media_state === "released" ? t("indep.noBack") : undefined}
              data-testid="back-to-source" aria-label={t("library.backToSource")}
            />
            </span>
            {focusRow.independent ? <span className={s.badge} data-testid="stage-independent">{t("indep.badge")}</span> : null}
            {focusRow.media_state === "released" ? <span className={s.mutedText}>{t("indep.released")}</span> : null}
          </div>
          {/* 标签行（03 §3.6）：有效标签，只有本地的可删；「+」加本地标签；「提升为区段标签…」（R5.6） */}
          <div className={s.tagRowWrap} onPointerDownCapture={(e) => (tagAt.current = { clientX: e.clientX, clientY: e.clientY })}>
          <Chips
            label={t("library.tags")}
            testId="stage-tags"
            items={(focusRow.tags ?? []).map((tg) => tagChip(tg))}
            onAction={(tag) => {
              const tg = (focusRow.tags ?? []).find((x) => x.tag === tag);
              if (tg) openTagMenu(focusRow, tg);
            }}
            onRemove={(tag) => {
              const local = (focusRow.tags ?? []).filter((x) => x.provenance === "local" && x.tag !== tag).map((x) => x.tag);
              void edit([focusRow.id], { local_tags: local }, "sample-tags");
            }}
            trailing={
              <>
                <AnchoredPanel
                  title={t("library.addTag")}
                  isOpen={tagOpen}
                  onOpenChange={(o) => {
                    setTagOpen(o);
                    setTagDraft("");
                  }}
                  width={300}
                  testId="add-tag-panel"
                  trigger={<Button size="sm" variant="flat" icon={<Plus />} aria-label={t("library.addTag")} data-testid="add-tag" />}
                  footer={
                    <Button size="sm" variant="primary" isDisabled={!tagDraft.trim()} onPress={addLocalTag}>
                      {t("library.addTagOk")}
                    </Button>
                  }
                >
                  <TextField value={tagDraft} onChange={setTagDraft} onSubmit={addLocalTag} autoFocus label={t("library.addTag")} placeholder={t("ann.tagHint")} testId="add-tag-input" />
                </AnchoredPanel>
                {(focusRow.tags ?? []).some((x) => x.provenance === "local") ? (
                  <Button size="sm" variant="flat" onPress={() => setPromoteFor(focusRow)} data-testid="promote">
                    {t("promote.menu")}
                  </Button>
                ) : null}
              </>
            }
          />
          </div>
          </div>
          </div>
          {focusedResult && stageHit?.pronunciation && (
            <PronunciationDetail hit={stageHit.pronunciation} fixed={hitRef(focusedResult, hitIndex)}
              index={cutIndex} onSelect={(cut) => setFocusHit({ id: focusRow.id, index: hitIndex, cut })} />
          )}
          {focusItem?._res && stageHit ? (
            <div className={s.stageActions}>
              <span className={s.hitNav} data-testid="hit-nav">
                <Button size="sm" variant="flat" icon={<ChevronLeft />} isDisabled={hitIndex <= 0} onPress={() => locate(focusItem, hitIndex - 1)} aria-label={t("search.hit.prev")} />
                <span className="num">{t("search.hit.nav", { i: hitIndex + 1, n: focusItem._res.hits.length })}</span>
                <Button size="sm" variant="flat" icon={<ChevronRight />} isDisabled={hitIndex >= focusItem._res.hits.length - 1} onPress={() => locate(focusItem, hitIndex + 1)} aria-label={t("search.hit.next")} />
              </span>
            </div>
          ) : null}
          <StageSpeech
            sample={focusRow}
            playhead={() => sampleAuditionPosition(focusRow.id)}
            playing={playing === focusRow.id && !!playingVer?.startsWith("original:")}
            onPlayRange={(a, b, loop) => void playRange(focusRow, a, b, loop)}
            onStop={stopAudition}
            lastPlayed={() => lastSampleAuditionPosition(focusRow.id)}
            stretchedFile={audioFile(focusRow.name, prepareSample(focusRow, "stretched", stageOpts(focusRow.id)))}
            onStretched={isSingle(focusRow.nature) ? undefined : () => void audition(focusRow, "stretched", stageOpts(focusRow.id))}
            stretchedPlaying={playing === focusRow.id && playingVer === "stretched:voice"}
            hit={stageHit && stageRange ? { a: stageRange.start, b: stageRange.end, approx: !!stageHit.evidence && !stageHit.evidence.strict, key: `${results.active}:${focusRow.id}:${hitIndex}:${cutIndex}` } : null}
            clipTick={clipTick}
          />
          {isSingle(focusRow.nature) || focusRow.nature === "music" ? null : (
            <StageRhythm
              sample={focusRow}
              playingKey={playing === focusRow.id ? playingVer : null}
              file={(version, sound) => audioFile(focusRow.name, prepareSample(focusRow, version, { ...stageOpts(focusRow.id), sound }))}
              onAudition={(version, sound) => void audition(focusRow, version, { ...stageOpts(focusRow.id), sound })}
            />
          )}
          <StageInfo
            sample={focusRow}
            onEdit={(fields, label) => void edit([focusRow.id], fields, label)}
            onOpen={(id) => void navigate({ page: "library", id })}
            onOpenStep={(st, assetId) => {
              void navigate({ page: "sources", sourceId: focusRow.source_id, assetId: assetId ?? undefined, a: st.sourceStart, b: st.sourceEnd, highlight: focusRow.id });
            }}
            extra={
              <div className={s.field}>
                <span className={s.fieldLabel}>{t("info.picture")}</span>
                <Button size="sm" variant="flat" onPress={() => setVisualFor({ ownerType: "sample", id: focusRow.id, name: focusRow.name })} data-testid="stage-visual">
                  {t("visual.menu")}
                </Button>
              </div>
            }
          />
        </>
      ) : (
        <EmptyState title={t("library.pickHint")} size="inline" />
      )}
    </section>
  );

  return (
    <div
      className={s.page}
      data-testid="page-library"
      data-drop={drop || undefined}
      onDragOver={(e) => {
        // 拖文件/文件夹进采样库 = 导入（06 §6.6）；页面内的拖拽不接
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDrop(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDrop(false);
        const paths = [...e.dataTransfer.files].map((f) => window.otto.files.pathOf(f)).filter(Boolean);
        if (paths.length) setImportPaths(paths);
      }}
    >
      <TopSlot page="library">
        <div className={s.purposeWide}>
          <Segmented<Purpose>
            variant="lens"
            value={purpose}
            onChange={setPurpose}
            label={t("library.purpose")}
            options={PURPOSES.map((p) => ({
              id: p,
              label: p === "all" ? t("library.all") : t(`nature.${p}`),
              mark: p !== "all" ? <NatureDot nature={p} /> : undefined,
              data: { "data-testid": `purpose-${p}` },
            }))}
          />
        </div>
        <div className={s.purposeNarrow}>
          <Menu head={t("library.purpose")} items={PURPOSES.map((id) => ({
            id: "purpose-" + id, label: id === "all" ? t("library.all") : t(`nature.${id}`),
            mark: id === "all" ? undefined : <NatureDot nature={id} />, run: () => setPurpose(id),
          }))} trigger={
            <Button size="sm" data-testid="purpose-menu" title={t("library.purpose")}>
              {purpose === "all" ? t("library.all") : t(`nature.${purpose}`)} <ChevronDown size={12} />
            </Button>
          } />
        </div>
      </TopSlot>
      <VisualDialog target={visualFor} onClose={() => setVisualFor(null)} />
      <InputSettingsDialog sourceId={sourceSettings} onClose={() => setSourceSettings(null)} onSaved={reloadFocus} />
      <ReplaceMediaDialog request={replaceFor} onClose={() => setReplaceFor(null)} />
      <IndependDialog ids={independFor} onClose={() => setIndependFor(null)} />
      <VideoDialog
        req={videoFor}
        onClose={() => setVideoFor(null)}
        onBind={(r) => {
          setVideoFor(null);
          setVisualFor({ ownerType: "sample", id: r.id, name: r.name });
        }}
      />
      <BatchDialog
        kind={batch?.kind ?? null}
        ids={batch?.ids ?? []}
        onClose={() => setBatch(null)}
        onDone={reloadFocus}
        onGoSource={(ref) => {
          setBatch(null);
          if (ref.sourceId && ref.start != null && ref.end != null) {
            void navigate({ page: "sources", sourceId: ref.sourceId, a: ref.start, b: ref.end });
          } else if (ref.sourceId) {
            void navigate({ page: "sources", sourceId: ref.sourceId, a: 0, b: 0 });
          }
        }}
      />
      <SaveFilterDialog
        isOpen={filterDialog === "save"}
        scope={find.tags}
        filters={filters}
        onClose={() => setFilterDialog(null)}
        onSaved={(id) => {
          loadFilters();
          setFind((f) => ({ ...f, preset: id }));
        }}
      />
      <ManageFiltersDialog isOpen={filterDialog === "manage"} filters={filters} onClose={() => setFilterDialog(null)} onChanged={loadFilters} />
      <ScopeExprDialog
        isOpen={filterDialog === "expr"}
        value={scopeExpression(find.tags, find.legacyExpr)}
        onClose={() => setFilterDialog(null)}
        onApply={(expr) => setFind((f) => ({ ...f, tags: { ...f.tags, expr }, legacyExpr: undefined }))}
      />
      <PromoteDialog sample={promoteFor} onClose={() => setPromoteFor(null)} onDone={reloadFocus} />
      <ImportDialog
        paths={importPaths}
        defaultWhole
        defaultNature={purpose === "all" ? "unclassified" : purpose}
        onClose={() => setImportPaths(null)}
        onImported={(r) => {
          reloadBrowse();
          if (r.sampleIds[0]) setOpenSample(r.sampleIds[0]);
        }}
      />
      {composer ? (
        <Composer
          mode={composer}
          setMode={setComposer}
          pronunciation={pronDraft}
          setPronunciation={setPronDraft}
          speech={speechDraft}
          setSpeech={setSpeechDraft}
          pitch={pitchDraft}
          setPitch={setPitchDraft}
          metrics={metricsDraft}
          setMetrics={setMetricsDraft}
          scope={scope}
          bpm={bpm}
          running={!!results.running}
          onFind={() => void runSearch()}
          onCancel={results.cancel}
          onClose={() => setComposer(null)}
        />
      ) : null}
      {hitMenu.node}
      {tagMenu.node}
      <SplitPane left={list} right={stage} ratio={split} onRatio={setSplit} label={t("library.splitter")} />
      {corpusIds && <CorpusDialog ids={corpusIds} close={closeCorpus} />}
      <ConfirmDialog
        isOpen={!!deleteIds}
        title={t("library.deleteTitle", { n: deleteIds?.length ?? 0 })}
        confirmLabel={t("library.delete")}
        danger
        onConfirm={() => void removeConfirmed()}
        onClose={() => setDeleteIds(null)}
        testId="sample-delete"
      >
        <div>{t("library.deleteWill")}</div>
        <div className={s.keep}>{t("library.deleteKeeps")}</div>
      </ConfirmDialog>
    </div>
  );
}

/** 第二行的副信息（UI_PLAN §2.2）：语音 / 未分类 = 节奏字形 + 音块数；调谐 = 音名 + 音高曲线；非调谐 = 起音时间 + 包络；
 *  只提示例外状态，裁切用 ◐。 */
function RowExtra(props: { r: SampleRow; g: SampleGlyph | undefined }) {
  const { r, g } = props;
  const status = r.analysis === "ok" ? null : r.analysis === "partial"
    ? <span title={t("library.analysis.partial")}>◐</span> : t(`library.analysis.${r.analysis}`);
  return <span className={s.extra} data-testid="row-analysis" data-analysis={r.analysis}>
    {g && <RowGlyph r={r} g={g} />}{status}
  </span>;
}

function RowGlyph({ r, g }: { r: SampleRow; g: SampleGlyph }) {
  if (g.blocks)
    return (
      <span className={s.extra}>
        <span className={s.extraGlyph} data-nature={r.nature}>
          <RhythmGlyph blocks={g.blocks} label={t("library.blocks", { n: g.blocks.length })} />
        </span>
        <span>{t("library.blocks", { n: g.blocks.length })}</span>
      </span>
    );
  if (r.nature === "pitched")
    return (
      <span className={s.extra}>
        {g.note ? (
          <b className={s.note2} data-nature="pitched">
            {g.note}
          </b>
        ) : null}
        {g.curve ? (
          <span className={s.extraGlyph} data-nature="pitched">
            <Sparkline values={g.curve} minSpan={6} label={t("library.pitchCurve")} />
          </span>
        ) : null}
      </span>
    );
  return (
    <span className={s.extra}>
      {g.attackMs != null ? <span className="num">{t("library.attack", { ms: g.attackMs })}</span> : null}
      {g.envelope ? (
        <span className={s.extraGlyph} data-nature="unpitched">
          <Sparkline values={g.envelope} log label={t("library.envelope")} />
        </span>
      ) : null}
    </span>
  );
}

function SampleThumb(props: { id: string }) {
  return <Thumb url={useThumb("sample", props.id)} testId="sample-thumb" />;
}
