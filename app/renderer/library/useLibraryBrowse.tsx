import { useUiPreference } from "../api/useUiPreference";
import { EMPTY_VIEW, listFilters, restoreView, sampleFilters, type SampleView } from "./sampleView";
import { resultScope } from "./search/resultScope";
import { blockWaveSwitch } from "../state/waveEdit";
import { timelineChanged } from "../api/changes";
import { usePageChanges, usePageRead, usePageSnapshot } from "../api/pageRead";
import { takeSample } from "../state/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { showFailure, call } from "../api/core";
import type { FacetValues, SampleGlyph, ResultPage, SearchPitchParams, SamplePage, SampleRow, SavedFilter, ResultHeader } from "../api/types";
import { t } from "../i18n";
import { projectTag } from "../state/project";
import { startAudition, useAudition } from "../state/audition";
import { useApp } from "../state/store";
import { type FindState, scopeExpression } from "./FindBar";
import { type ComposerMode } from "./search/Composer";
import { newPronunciationDraft } from "./search/Pronunciation";
import type { MetricsDraft } from "./search/MetricsComposer";
import { newPitchDraft } from "./search/PitchComposer";
import { newSpeechDraft } from "./search/SpeechComposer";
import { BROWSE, useResults } from "./search/useResults";
import { useLibrarySelection } from "./useLibrarySelection";
import { PageSize, PAGE_SIZES, Sort, SORTS, Direction, defaultDirection, FIT_ROW_HEIGHT, HIT_CHIPS_HEIGHT, Purpose, SampleItem, Item, toItem } from "./libraryModel";

const NO_GLYPHS: Record<string, SampleGlyph> = {};

export function useLibraryBrowse() {
  const ready = useApp((st) => st.core.state === "ready");
  const page = useApp((st) => st.page);
  const toast = useApp((st) => st.toast);
  const openSample = useApp((st) => st.openSample);
  const setOpenSample = useApp((st) => st.setOpenSample);
  const [browseView, updateBrowse] = useState(EMPTY_VIEW);
  // 检索浮层与固定结果（UI_PLAN §2.1、§2.4）
  const bpm = useApp((st) => st.bpm);
  const [composer, setComposer] = useState<ComposerMode | null>(null);
  const [pronDraft, setPronDraft] = useState(newPronunciationDraft);
  const [speechDraft, setSpeechDraft] = useState(newSpeechDraft);
  const [pitchDraft, setPitchDraft] = useState(newPitchDraft);
  const [focusHit, setFocusHit] = useState<{ id: string; index: number; cut?: number; selection?: number } | null>(null);
  const [pad, setPad] = useState(false);
  // 查找栏 + 范围行（UI_PLAN §2.3）、排序、分页；重启恢复（勾选不恢复）
  const { anchor } = browseView;
  const currentProject = useApp((st) => st.currentProject);
  const currentTag = projectTag(currentProject);
  const [sort, chooseSort] = useState<Sort>("created");
  const [direction, setDirection] = useState<Direction>("desc");
  function setSort(key: Sort) {
    if (key !== sort) { chooseSort(key); setDirection(defaultDirection(key)); }
  }
  const [pageSize, setPageSize] = useState<PageSize>("fit");
  const [fitRows, setFitRows] = useState(20);
  const [resultRows, setResultRows] = useState(20);
  const [filters, setFilters] = useState<SavedFilter[]>([]);
  const [facetList, setFacetList] = useState<{ tab: string; values: FacetValues } | null>(null);
  const plusRef = useRef<HTMLInputElement>(null);
  const sampleGrid = useRef<HTMLDivElement>(null);
  const libraryScope = useApp((st) => st.libraryScope);
  const setLibraryScope = useApp((st) => st.setLibraryScope);
  const limit = pageSize === "fit" ? fitRows : pageSize;
  const setAnchor = (anchor: number) => updateBrowse(v => ({ ...v, anchor }));
  const offset = Math.floor(anchor / limit) * limit;
  const [focus, updateFocus] = useState<string | null>(null);
  const setFocus = useCallback((next: string | null) => {
    if (!blockWaveSwitch()) updateFocus(next);
  }, []);
  const auditionRequest = useAudition((st) => st.current?.request);
  const playing = auditionRequest?.target.kind === "sample" ? auditionRequest.target.sampleId : null;
  const playingVer = playing != null && auditionRequest ? `${auditionRequest.version}:${auditionRequest.sound}` : null;
  const stageRhythm = useApp((st) => st.stageRhythm);
  const [focusDetail, setFocusRow] = useState<SampleRow | null>(null);
  const focusRow = focusDetail?.id === focus ? focusDetail : null;
  const [split, setSplit] = useState(0.5);
  const [browseRestored, setBrowseRestored] = useState(false);
  const browseStateRead = useRef(false);

  const query = useMemo(() => listFilters(browseView, currentTag), [browseView, currentTag]);
  const queryKey = JSON.stringify(query);
  const [loaded, setLoaded] = useState<{ query: string; page: SamplePage } | null>(null);
  const data = loaded?.query === queryKey ? loaded.page : null;

  const browseRequest = useRef(0);
  const load = useCallback(
    async (off: number) => {
      const request = ++browseRequest.current;
      try {
        let r = await call("samples.list", { ...query, sort, direction, offset: off, limit });
        if (request !== browseRequest.current) return;
        const last = Math.max(0, Math.ceil(r.total / limit) - 1) * limit;
        if (off > last) {
          r = await call("samples.list", { ...query, sort, direction, offset: last, limit });
          if (request !== browseRequest.current) return;
          setAnchor(last);
        }
        setLoaded({ query: queryKey, page: r });
      } catch (e) {
        if (request === browseRequest.current) showFailure(e);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, sort, direction, limit],
  );
  const browse = useRef({ load, offset });
  browse.current = { load, offset };
  const reloadBrowse = useCallback(() => void browse.current.load(browse.current.offset), []);

  // 保存筛选器与分面的值（范围行「＋」聚焦时刷新计数）
  const loadFilters = useCallback(() => void call("filters.list", {}).then(setFilters, () => {}), []);
  useEffect(() => {
    if (ready) loadFilters();
  }, [ready, loadFilters]);
  usePageChanges("library", (d) => {
    if ((d as Record<string, string[]>).saved_filter) loadFilters();
  });

  // 分栏比例：重启恢复（UI_PLAN §2）
  useEffect(() => {
    if (!ready || browseRestored) return;
    let live = true;
    void call("ui.get", { page: "library" }).then(async (v) => {
      if (!live) return;
      if (typeof v.split === "number") setSplit(v.split);
      const f = v.find as Partial<FindState> & { purpose?: Purpose; sort?: Sort; direction?: Direction; anchor?: number; pageSize?: PageSize; metricsDraft?: unknown; projectOnly?: boolean; expr?: string } | undefined;
      if (f && typeof f === "object") {
        const saved = restoreView({ ...f, find: f });
        const { tags } = saved.find;
        let legacyExpr = f.legacyExpr ?? f.expr?.trim();
        if (legacyExpr) {
          const expr = scopeExpression(tags, legacyExpr);
          // 两个旧字段各自有长度和词项上限。合并超限时保留原查询，等待用户改写。
          const valid = !tags.expr.trim() || await call("tags.checkExpr", { expr }).then((r) => r.ok, () => false);
          if (!live) return;
          if (valid) {
            tags.expr = expr;
            legacyExpr = undefined;
          }
        }
        updateBrowse(current => ({
          ...saved, find: { ...saved.find, source: current.find.source, legacyExpr },
        }));
        if (f.sort && SORTS.includes(f.sort)) {
          chooseSort(f.sort);
          setDirection(f.direction === "asc" || f.direction === "desc" ? f.direction : defaultDirection(f.sort));
        }
        if (f.pageSize && PAGE_SIZES.includes(f.pageSize)) setPageSize(f.pageSize);
      }
      browseStateRead.current = true;
      setBrowseRestored(true);
    }, error => {
      if (!live) return;
      showFailure(error);
      setBrowseRestored(true);
    });
    return () => { live = false; };
  }, [ready, browseRestored]);
  useUiPreference("library", "split", split, browseRestored && browseStateRead.current, 300);
  useEffect(() => {
    if (!ready || !browseRestored || !browseStateRead.current) return;
    const { find, purpose, metricsDraft, projectOnly } = browseView;
    const { source: _s, legacyExpr, ...keep } = find;
    void call("ui.set", { page: "library", key: "find", value: { ...keep, ...(legacyExpr ? { legacyExpr } : {}), purpose, sort, direction, pageSize, metricsDraft, projectOnly, anchor: find.source ? 0 : anchor } }).catch(showFailure);
  }, [browseView, sort, direction, pageSize, anchor, ready, browseRestored]);

  const refreshTick = useApp((st) => st.refreshTick);
  const libraryVisible = page === "library";
  // 只在真正更换筛选或排序时回第一页。尺寸变化、回到采样库、手动刷新都读当前位置。
  const paging = useRef<{ key: string; sort: Sort; direction: Direction; limit: number; refreshTick: number } | null>(null);
  useEffect(() => {
    if (!ready || !browseRestored || !libraryVisible) return;
    const prev = paging.current;
    paging.current = { key: queryKey, sort, direction, limit, refreshTick };
    const changed = !!prev && prev.key !== queryKey;
    if (!prev) {
      void load(offset);
    } else if (changed || prev.sort !== sort || prev.direction !== direction) {
      setAnchor(0);
      void load(0);
    } else if (prev.limit !== limit || prev.refreshTick !== refreshTick) {
      reloadBrowse();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, browseRestored, queryKey, sort, direction, limit, libraryVisible, refreshTick]);

  // 资料变了（任务完成、后台补分析、别处的编辑）：当前页已有的行就地换成最新状态（分析标识、名称、标签……），
  // 不插入、不删除、不重排（P8；所有者 2026-11-05，DECISIONS §13）。新增的采样仍等「刷新浏览列表」。合并 400 毫秒。
  const dataRef = useRef(data);
  dataRef.current = data;
  const patchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  usePageChanges("library", (d, resumed) => {
    if (!Object.keys(d).some(k => k !== "setting" && k !== "saved_filter")) return;
    if (patchTimer.current) clearTimeout(patchTimer.current);
    patchTimer.current = null;
    // Translation and candidate updates already reload both browse and fixed results below.
    if (d.translation || d.subtitle_candidates || d.setting?.some(k => k.startsWith("subtitle.translation_"))) return;
    if (resumed) return reloadBrowse();
    patchTimer.current = setTimeout(() => {
      if (useApp.getState().page !== "library") return;
      patchTimer.current = null;
      const page0 = dataRef.current;
      if (!page0?.rows.length) return;
      void call("samples.rows", { ids: page0.rows.map((r) => r.id) }).then((fresh) => {
        const byId = new Map(fresh.map((r) => [r.id, r]));
        // 期间整页重读过（换页、换条件、刷新）就不再合并：那份已经是最新的
        setLoaded(cur => cur?.page === page0
          ? { ...cur, page: { ...page0, rows: page0.rows.map(r => byId.get(r.id) ?? r) } } : cur);
      }, () => {});
    }, 400);
  });
  useEffect(() => {
    if (libraryVisible && patchTimer.current) {
      clearTimeout(patchTimer.current);
      patchTimer.current = null;
      reloadBrowse();
    }
  }, [libraryVisible, reloadBrowse]);
  useEffect(() => () => void (patchTimer.current && clearTimeout(patchTimer.current)), []);

  // 截取、回导、相关采样等只打开详情，保留列表、标签和浏览位置。
  useEffect(() => {
    if (!openSample || !ready) return;
    setFocus(openSample);
    setFocusHit(null);
    setOpenSample(null);
  }, [openSample, ready, setOpenSample]);

  const reloadFocus = usePageRead("library",
    focus && (!openSample || openSample === focus) && !focus.startsWith("asset:") && !focus.startsWith("gone:") ? focus : null,
    async () => takeSample(focus!), setFocusRow, () => setFocusRow(null));
  useEffect(() => { if (!focus) setFocusRow(null); }, [focus]);

  /** 在舞台波形上播放资产的一段（光标处、选区、循环） */
  const playRange = (r: SampleRow, a: number, b: number, loop = false) =>
    startAudition({ target: { kind: "sample", sampleId: r.id, location: { page: "library", id: r.id, range: { a, b } } }, name: r.name }, () => ({ assetId: r.asset_id, sampleId: r.id, start: a, end: b, loop, content: a === r.start && b === r.end ? r.name : undefined }));

  // 固定结果（04 §4.2.10）：恢复不重搜；翻页只读；检索完成 → 新标签并激活、收起浮层
  const navigationKey = JSON.stringify([page, queryKey, sort, direction, pageSize, anchor, focus]);
  const results = useResults(ready, navigationKey, browseView.find.source?.name, (r: ResultHeader, activated) => {
    if (activated) setComposer(null);
    if (r.stats) toast({ text: t("search.done", { n: r.stats.samples, m: r.stats.hits }) });
  });
  const { setActive: setResultTab, activeResult, activeTemporary: temporary } = results;
  const candidates = temporary?.ids;
  const inResult = !!activeResult;
  const tracks = activeResult?.kind === "pitch" && (activeResult.query as SearchPitchParams).mode === "sources";
  const browsing = results.active === BROWSE;
  const facets = facetList?.tab === results.active ? facetList.values : null;
  const loadFacets = () => {
    if (tracks) return;
    const tab = results.active;
    void call("tags.facets", activeResult ? { resultId: activeResult.id } : candidates ? { orderedIds: candidates } : {})
      .then(values => setFacetList({ tab, values }), showFailure);
  };
  const view = browsing || tracks ? browseView : results.view;
  const { find, purpose, projectOnly, metricsDraft } = view;
  const pageFilters = useMemo(() => browsing ? query : tracks ? {} : listFilters(view, currentTag), [browsing, query, tracks, view, currentTag]);
  const filtered = Object.keys(pageFilters).length > 0;
  const selectionKey = JSON.stringify([results.active, pageFilters]);
  const updateFilters = (change: (v: SampleView) => SampleView) => {
    if (browsing || tracks) {
      if (tracks) setResultTab(BROWSE);
      updateBrowse(change);
    } else {
      results.updateView(old => {
        const next = change(old);
        if (JSON.stringify(listFilters(old, currentTag)) === JSON.stringify(listFilters(next, currentTag))) return next;
        return { ...next, anchor: 0 };
      });
    }
  };
  const setFind = (change: (f: FindState) => FindState) => updateFilters(v => {
    const find = change(v.find);
    return find === v.find ? v : { ...v, find };
  });
  const setPurpose = (purpose: Purpose) => updateFilters(v => ({ ...v, purpose }));
  const setProjectOnly = (projectOnly: boolean) => updateFilters(v => ({ ...v, projectOnly }));
  const setMetricsDraft = (metricsDraft: MetricsDraft) => updateFilters(v => ({ ...v, metricsDraft }));
  const replaceBrowse = (find: FindState) => {
    setResultTab(BROWSE);
    updateBrowse({ ...EMPTY_VIEW, find });
  };
  // ⌘F：聚焦查找栏的文字（UI_PLAN §7）
  useEffect(() => {
    if (page !== "library") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        // ⌘F 聚焦查找栏的文字；⌘⇧F 聚焦范围行的「＋」（UI_PLAN §7）
        if (tracks) setResultTab(BROWSE);
        setComposer(null);
        const shift = e.shiftKey;
        requestAnimationFrame(() => {
          if (shift) plusRef.current?.focus();
          else document.querySelector<HTMLInputElement>('[data-testid="library-search"]')?.focus();
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page, tracks, setResultTab]);

  const activeHit = auditionRequest?.target.kind === "hit" ? auditionRequest.target.ref : null;
  const hitPlaying = activeHit?.resultId === results.active ? activeHit : null;
  // 只加临时原片条件。保留用户自己的筛选，并切回浏览以显示新范围。
  useEffect(() => {
    if (!libraryScope || !browseRestored) return;
    updateBrowse(v => ({ ...v, find: { ...v.find, source: libraryScope } }));
    setResultTab(BROWSE);
    setLibraryScope(null);
  }, [libraryScope, browseRestored, setLibraryScope, setResultTab]);
  const openTemporary = (kind: "agent" | "lookup", ids: string[], lookup?: import("./lookupSegments").LookupSnapshot) => {
    setFocus(ids[0]!);
    setFocusHit(null);
    return results.openTemporary(kind, ids, lookup);
  };
  const fit = pageSize === "fit";
  const resultLimit = pageSize === "fit" ? resultRows : pageSize;
  const [temporaryRows, setTemporaryRows] = useState(20);
  const temporaryLimit = pageSize === "fit" ? temporaryRows : pageSize;
  useEffect(() => {
    const grid = sampleGrid.current;
    if (!fit || !grid) return;
    const measure = () => {
      if (grid.clientHeight) {
        const height = grid.clientHeight - (inResult ? HIT_CHIPS_HEIGHT : 0);
        const count = Math.max(1, Math.min(500, Math.floor(height / FIT_ROW_HEIGHT)));
        if (inResult) setResultRows(count);
        else if (candidates) setTemporaryRows(count);
        else setFitRows(count);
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
  }, [fit, inResult, candidates]);

  // A local view restricts list reads and bulk selection only. Searches always use the original scope.
  const activeScope = useMemo(() => {
    if (activeResult) return resultScope(activeResult);
    if (candidates) return { orderedIds: candidates };
    return sampleFilters(browseView, currentTag);
  }, [activeResult, candidates, browseView, currentTag]);
  const sampleQuery = candidates ? { ...pageFilters, orderedIds: candidates } : query;
  const resultParams = { id: results.active, ...(inResult && filtered && { filters: pageFilters }) };
  const tabLimit = inResult ? resultLimit : temporaryLimit;
  const tabOffset = Math.floor(results.view.anchor / tabLimit) * tabLimit;
  const tabKey = browsing ? null : JSON.stringify([selectionKey, tabOffset, tabLimit, refreshTick]);
  const [loadedTab, setLoadedTab] = useState<{ key: string; data: SamplePage | ResultPage } | null>(null);
  const tabPage = loadedTab?.key === tabKey ? loadedTab.data : null;
  const temporaryPage = tabPage && !("result" in tabPage) ? tabPage : null;
  const resPage = tabPage && "result" in tabPage ? tabPage : null;
  const moveTab = (anchor: number) => results.updateView(v => ({ ...v, anchor }));
  const reloadActiveResult = usePageRead<SamplePage | ResultPage>("library", tabKey,
    () => temporary
      ? call("samples.list", { ...sampleQuery, offset: tabOffset, limit: tabLimit })
      : call("results.page", { ...resultParams, offset: tabOffset, limit: tabLimit }),
    page => {
      const last = Math.max(0, Math.ceil(page.total / tabLimit) - 1) * tabLimit;
      if (tabOffset > last) moveTab(last);
      else setLoadedTab({ key: tabKey!, data: page });
    });
  useEffect(() => setFocusHit(null), [results.active]);
  const { checked, setChecked, checkAllMatching } = useLibrarySelection(selectionKey, sampleQuery, inResult ? resultParams : null);
  const [glyphRevision, refreshGlyphs] = useState(0);
  usePageChanges("library", (event) => {
    const changes = event;
    if (changes.measure || changes.asset || changes.range_tag || changes.segment) refreshGlyphs(n => n + 1);
    if ((temporary || (inResult && filtered)) && (changes.sample || changes.measure || changes.source || changes.asset || changes.range_tag)) reloadActiveResult();
    else if (activeResult?.kind === "speech" && timelineChanged(changes)) reloadActiveResult();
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
      updateFocus((id) => id && retired.has(id) ? null : id);
    }
  });
  const samplePage = temporary ? temporaryPage : data;
  const items: Item[] = inResult ? (resPage?.rows ?? []).map(toItem) : (samplePage?.rows ?? []);
  const rows = items.filter((r): r is SampleItem => !r.other);
  const glyphRows = rows.filter(r => !r.dead);
  const glyphKey = ready && glyphRows.length
    ? JSON.stringify(glyphRows.map(r => [r.id, r.version, r.nature, r.analysis])) : null;
  const glyphs = usePageSnapshot("library", glyphKey, JSON.stringify([refreshTick, glyphRevision]),
    () => call("samples.glyphs", { ids: glyphRows.map(r => r.id) }), () => {}) ?? NO_GLYPHS;

  // 项目图标先于列表的 400ms 合并刷新更新。只推进刚写入的版本，避免紧接着打星用到旧版本。
  const applyProjectVersions = (versions: Map<string, number>) => {
    setLoaded(cur => {
      if (!cur) return cur;
      const rows = cur.page.rows.map(r => versions.get(r.id) === r.version ? { ...r, version: r.version + 1 } : r);
      return { ...cur, page: { ...cur.page, rows } };
    });
  };

  const applyEdit = (ids: string[], fields: Record<string, unknown>) => {
    const patch = (r: SampleRow) => ids.includes(r.id) ? { ...r, ...fields, version: r.version + 1 } : r;
    setLoaded(cur => cur && { ...cur, page: { ...cur.page, rows: cur.page.rows.map(patch) } });
    setFocusRow(row => row && patch(row));
    reloadActiveResult();
  };
  const total = inResult ? (resPage?.total ?? 0) : (samplePage?.total ?? 0);
  const size = browsing ? limit : tabLimit;
  const pageOffset = browsing ? offset : tabOffset;
  const pages = Math.max(1, Math.ceil(total / size));
  const pageNo = Math.floor(pageOffset / size) + 1;
  const goto = (p: number) => {
    const off = (Math.max(1, Math.min(pages, p)) - 1) * size;
    if (!browsing) return moveTab(off);
    setAnchor(off);
    void load(off);
  };
  return {
    candidates, openTemporary, temporaryPage, browseRestored: browseRestored && results.restored, browseLoaded: data !== null,
    ready, page, toast, purpose, setPurpose, importPurpose: browseView.purpose, bpm, composer, setComposer, pronDraft, setPronDraft, speechDraft,
    setSpeechDraft, pitchDraft, setPitchDraft, metricsDraft, setMetricsDraft, focusHit, setFocusHit, pad,
    setPad, find, setFind, currentTag, projectOnly, setProjectOnly, tracks, filtered, replaceBrowse,
    sort, setSort, direction, setDirection, pageSize,
    setPageSize, filters, facets, plusRef, sampleGrid, total, pages, pageNo, goto,
    offset: pageOffset, data: samplePage, applyProjectVersions, applyEdit, glyphs, focus,
    setFocus, checked, setChecked, auditionRequest, playing, playingVer, stageRhythm, checkAllMatching, focusRow,
    split, setSplit, scope: activeScope, metrics: pageFilters.metrics, query: browsing ? query : activeScope, reloadBrowse, loadFilters, loadFacets, refreshTick,
    reloadFocus, playRange, results, setResultTab, hitPlaying, inResult, resPage,
    fit, reloadActiveResult, items, rows,
  };
}
