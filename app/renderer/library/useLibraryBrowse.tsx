import { resultScope } from "./search/resultScope";
import { blockWaveSwitch } from "../state/waveEdit";
import { usePageChanges, usePageRead } from "../api/pageRead";
import { takeSample } from "../state/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { showFailure, call } from "../api/core";
import type { FacetValues, SampleGlyph, ResultPage, SampleFilter, SamplePage, SampleRow, SavedFilter, ResultHeader } from "../api/types";
import { t } from "../i18n";
import { projectTag } from "../state/project";
import { startAudition, useAudition } from "../state/audition";
import { useApp } from "../state/store";
import { EMPTY_FIND, type FindState, normScope, scopeExpression, scopeSize } from "./FindBar";
import { type ComposerMode } from "./search/Composer";
import { newPronunciationDraft } from "./search/Pronunciation";
import { metricFilter, newMetricsDraft, restoreMetricsDraft } from "./search/MetricsComposer";
import { newPitchDraft } from "./search/PitchComposer";
import { newSpeechDraft } from "./search/SpeechComposer";
import { BROWSE, useResults } from "./search/useResults";
import { PageSize, PAGE_SIZES, Sort, SORTS, Direction, defaultDirection, FIT_ROW_HEIGHT, HIT_CHIPS_HEIGHT, Purpose, PURPOSES, SampleItem, Item, toItem } from "./libraryModel";

export function useLibraryBrowse() {
  const ready = useApp((st) => st.core.state === "ready");
  const page = useApp((st) => st.page);
  const toast = useApp((st) => st.toast);
  const openSample = useApp((st) => st.openSample);
  const setOpenSample = useApp((st) => st.setOpenSample);
  const [purpose, setPurpose] = useState<Purpose>("all");
  // 检索浮层与固定结果（UI_PLAN §2.1、§2.4）
  const bpm = useApp((st) => st.bpm);
  const [composer, setComposer] = useState<ComposerMode | null>(null);
  const [pronDraft, setPronDraft] = useState(newPronunciationDraft);
  const [speechDraft, setSpeechDraft] = useState(newSpeechDraft);
  const [pitchDraft, setPitchDraft] = useState(newPitchDraft);
  const [metricsDraft, setMetricsDraft] = useState(() => newMetricsDraft("transient"));
  const [loadedResult, setResPage] = useState<ResultPage | null>(null);
  const [focusHit, setFocusHit] = useState<{ id: string; index: number; cut?: number; selection?: number } | null>(null);
  const [pad, setPad] = useState(false);
  // 查找栏 + 范围行（UI_PLAN §2.3）、排序、分页；重启恢复（勾选不恢复）
  const [find, updateFind] = useState<FindState>(EMPTY_FIND);
  const currentProject = useApp((st) => st.currentProject);
  const currentTag = projectTag(currentProject);
  const [projectOnly, setProjectOnly] = useState(false);
  const projectFilter = projectOnly ? currentTag : undefined;
  const [sort, chooseSort] = useState<Sort>("created");
  const [direction, setDirection] = useState<Direction>("desc");
  function setSort(key: Sort) {
    if (key !== sort) { chooseSort(key); setDirection(defaultDirection(key)); }
  }
  const [pageSize, setPageSize] = useState<PageSize>("fit");
  const [fitRows, setFitRows] = useState(20);
  const [resultRows, setResultRows] = useState(20);
  const [filters, setFilters] = useState<SavedFilter[]>([]);
  const [facets, setFacets] = useState<FacetValues | null>(null);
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
  const [focus, updateFocus] = useState<string | null>(null);
  const setFocus = useCallback((next: string | null) => {
    if (!blockWaveSwitch()) updateFocus(next);
  }, []);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const auditionRequest = useAudition((st) => st.current?.request);
  const playing = auditionRequest?.target.kind === "sample" ? auditionRequest.target.sampleId : null;
  const playingVer = playing != null && auditionRequest ? `${auditionRequest.version}:${auditionRequest.sound}` : null;
  const stageRhythm = useApp((st) => st.stageRhythm);
  const [focusDetail, setFocusRow] = useState<SampleRow | null>(null);
  const focusRow = focusDetail?.id === focus ? focusDetail : null;
  const [split, setSplit] = useState(0.5);
  const [browseRestored, setBrowseRestored] = useState(false);
  const browseStateRead = useRef(false);

  /** 浏览标签的检索范围（用途 + 查找栏 + 范围行 + 临时原片块）；单音指标是浏览里的即时筛选，另外加在列表查询上 */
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
  const query = useMemo<SampleFilter>(() => ({ ...scope, metrics }), [scope, metrics]);
  const queryKey = JSON.stringify(query);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);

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
        setData(r);
        setLoadedQuery(queryKey);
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
  const loadFacets = useCallback(() => void call("tags.facets", {}).then(setFacets, () => {}), []);
  useEffect(() => {
    if (ready) loadFilters();
  }, [ready, loadFilters]);
  usePageChanges("library", (d) => {
    if ((d as Record<string, string[]>).saved_filter) loadFilters();
  });

  // 分栏比例：重启恢复（UI_PLAN §2）
  useEffect(() => {
    if (!ready || browseRestored) return;
    void call("ui.get", { page: "library" }).then(async (v) => {
      if (typeof v.split === "number") setSplit(v.split);
      const f = v.find as Partial<FindState> & { purpose?: Purpose; sort?: Sort; direction?: Direction; anchor?: number; pageSize?: PageSize; metricsDraft?: unknown; projectOnly?: boolean; expr?: string } | undefined;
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
        updateFind((current) => ({ ...EMPTY_FIND, source: current.source, text: f.text ?? "", starred: !!f.starred, tags, legacyExpr, preset: f.preset ?? null }));
        setProjectOnly(f.projectOnly === true);
        if (f.purpose && PURPOSES.includes(f.purpose)) setPurpose(f.purpose);
        if (f.sort && SORTS.includes(f.sort)) {
          chooseSort(f.sort);
          setDirection(f.direction === "asc" || f.direction === "desc" ? f.direction : defaultDirection(f.sort));
        }
        if (typeof f.anchor === "number" && Number.isSafeInteger(f.anchor) && f.anchor >= 0) setAnchor(f.anchor);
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
    void call("ui.set", { page: "library", key: "find", value: { ...keep, ...(legacyExpr ? { legacyExpr } : {}), purpose, sort, direction, pageSize, metricsDraft, projectOnly, anchor: find.source ? 0 : anchor } });
  }, [find, purpose, sort, direction, pageSize, metricsDraft, projectOnly, anchor, ready, browseRestored]);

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
    // 条件变化清空勾选（UI_PLAN §6.1）；排序、翻页和窗口变化保留勾选。
    if (changed) {
      setChecked((c) => {
        if (c.size) toast({ text: t("library.checkCleared", { n: c.size }) });
        return new Set();
      });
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
        setData((cur) => (cur !== page0 ? cur : cur && { ...cur, rows: cur.rows.map((r) => byId.get(r.id) ?? r) }));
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
  const [resultPositions, setResultPositions] = useState<Record<string, number>>({});
  const navigationKey = JSON.stringify([page, queryKey, sort, direction, pageSize, anchor, focus, resultPositions]);
  const results = useResults(ready, navigationKey, find.source?.name, (r: ResultHeader, activated) => {
    if (activated) setComposer(null);
    if (r.stats) toast({ text: t("search.done", { n: r.stats.samples, m: r.stats.hits }) });
  });
  const { setActive: setResultTab } = results;
  // Explicit browse edits (including palette commands and the detail tag menu) belong on Browse.
  const setFind: typeof updateFind = useCallback(next => {
    if (results.active !== BROWSE) setResultTab(BROWSE);
    updateFind(next);
  }, [results.active, setResultTab]);
  // ⌘F：聚焦查找栏的文字（UI_PLAN §7）
  useEffect(() => {
    if (page !== "library") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        // ⌘F 聚焦查找栏的文字；⌘⇧F 聚焦范围行的「＋」（UI_PLAN §7）
        if (results.active !== BROWSE) setResultTab(BROWSE);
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
  }, [page, results.active, setResultTab]);

  const activeHit = auditionRequest?.target.kind === "hit" ? auditionRequest.target.ref : null;
  const hitPlaying = activeHit?.resultId === results.active ? activeHit : null;
  // 只加临时原片条件。保留用户自己的筛选，并切回浏览以显示新范围。
  useEffect(() => {
    if (!libraryScope || !browseRestored) return;
    updateFind((f) => ({ ...f, source: libraryScope }));
    setResultTab(BROWSE);
    setLibraryScope(null);
  }, [libraryScope, browseRestored, setLibraryScope, setResultTab]);
  const temporary = results.activeTemporary;
  const candidates = temporary?.ids;
  const inResult = results.active !== BROWSE && !temporary;
  const openTemporary = (kind: "agent" | "lookup", ids: string[], lookup?: import("./lookupSegments").LookupSnapshot) => {
    setFocus(ids[0]!);
    setFocusHit(null);
    return results.openTemporary(kind, ids, lookup);
  };
  const resPage = loadedResult?.result.id === results.active ? loadedResult : null;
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

  // 临时页只重读当前可用的采样。浏览页的数据和位置独立保留，切页不触发重新排序。
  const temporaryOffset = Math.floor((temporary?.anchor ?? 0) / temporaryLimit) * temporaryLimit;
  const temporaryKey = temporary ? JSON.stringify([temporary.id, temporaryOffset, temporaryLimit, refreshTick]) : null;
  const [loadedTemporary, setLoadedTemporary] = useState<{ key: string; data: SamplePage } | null>(null);
  const temporaryPage = loadedTemporary?.key === temporaryKey ? loadedTemporary.data : null;
  const reloadTemporary = usePageRead("library", temporaryKey,
    () => call("samples.list", { orderedIds: candidates, offset: temporaryOffset, limit: temporaryLimit }),
    page => {
      const last = Math.max(0, Math.ceil(page.total / temporaryLimit) - 1) * temporaryLimit;
      if (temporaryOffset > last) results.moveTemporary(last);
      else setLoadedTemporary({ key: temporaryKey!, data: page });
    });
  const activeScope = useMemo(() => {
    if (results.activeResult) return resultScope(results.activeResult);
    if (candidates) return { orderedIds: candidates };
    return scope;
  }, [results.activeResult, candidates, scope]);
  const activeQuery = results.active === BROWSE ? query : activeScope;

  const resAnchor = resultPositions[results.active] ?? 0;
  const resOffset = Math.floor(resAnchor / resultLimit) * resultLimit;
  const resultRequest = useRef(0);
  const loadResult = useCallback(async (id: string, off: number) => {
    const request = ++resultRequest.current;
    try {
      const result = await call("results.page", { id, offset: off, limit: resultLimit });
      if (request === resultRequest.current) setResPage(result);
    } catch {
      if (request === resultRequest.current) setResPage(null);
    }
  }, [resultLimit]);
  const current = { id: results.active, offset: resOffset, load: loadResult, temporary };
  const currentResult = useRef(current);
  currentResult.current = current;
  const reloadActiveResult = () => {
    const { id, offset, load, temporary } = currentResult.current;
    if (temporary) reloadTemporary();
    else if (id !== BROWSE) void load(id, offset);
  };
  useEffect(() => {
    ++resultRequest.current;
    if (!inResult) setResPage(null);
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
  usePageChanges("library", (event) => {
    const changes = event;
    if (temporary && (changes.sample || changes.measure || changes.source || changes.asset || changes.range_tag)) reloadTemporary();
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
  const glyphKey = items.map((x) => x.id).join(",");
  useEffect(() => {
    const ids = items.filter((x) => !x.dead && !x.other).map((x) => x.id);
    if (!ready || !ids.length) return setGlyphs({});
    let live = true;
    void call("samples.glyphs", { ids }).then((g) => live && setGlyphs(g), () => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glyphKey, ready, refreshTick]);
  return {
    candidates, openTemporary, temporaryPage, browseRestored: browseRestored && results.restored, browseLoaded: loadedQuery === queryKey,
    ready, page, toast, purpose, setPurpose, bpm, composer, setComposer, pronDraft, setPronDraft, speechDraft,
    setSpeechDraft, pitchDraft, setPitchDraft, metricsDraft, setMetricsDraft, focusHit, setFocusHit, pad,
    setPad, find, setFind, currentTag, projectOnly, setProjectOnly, projectFilter, sort, setSort, direction, setDirection, pageSize,
    setPageSize, filters, facets, plusRef, sampleGrid, limit: inResult ? resultLimit : temporary ? temporaryLimit : limit,
    setAnchor, offset: temporary ? temporaryOffset : offset, data: samplePage, setData, glyphs, focus,
    setFocus, checked, setChecked, auditionRequest, playing, playingVer, stageRhythm, setFocusRow, focusRow,
    split, setSplit, scope: activeScope, metrics: results.active === BROWSE ? metrics : null, query: activeQuery, load, browse, reloadBrowse, loadFilters, loadFacets, refreshTick,
    reloadFocus, playRange, setResultPositions, results, setResultTab, hitPlaying, inResult, resPage,
    fit, resOffset, reloadActiveResult, items, rows,
  };
}
