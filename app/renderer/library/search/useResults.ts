import { useJobFinished } from "../../state/jobs";
// 采样库标签页（DECISIONS §13）：浏览、固定检索结果、临时候选和反查结果。
// 检索完成后加新标签；等待期间用户已继续浏览时，留在当前位置。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { restoreView, type SampleView } from "../sampleView";
import { showFailure, messageOf, call, useCoreEvent } from "../../api/core";
import type { JobSummary, PronunciationParams, ResultHeader, SearchFinished } from "../../api/types";
import { t } from "../../i18n";
import { useApp } from "../../state/store";

export const BROWSE = "browse";

import type { ScopeOrigin } from "./resultScope";
import type { LookupSnapshot } from "../lookupSegments";
interface TemporaryTab extends Partial<LookupSnapshot> {
  id: string;
  kind: "agent" | "lookup";
  number: number;
  createdAt: string;
  ids: string[];
  anchor: number;
  filters?: Omit<SampleView, "anchor">;
}

function fixedView(tab: ResultHeader) {
  return restoreView((tab.uiState as { listView?: unknown } | null)?.listView);
}

function isTemporaryTab(tab: unknown): tab is TemporaryTab {
  if (!tab || typeof tab !== "object") return false;
  const t = tab as Partial<TemporaryTab>;
  return typeof t.id === "string" && t.id.startsWith("temporary:") &&
    (t.kind === "agent" || t.kind === "lookup") && typeof t.createdAt === "string" &&
    Number.isSafeInteger(t.number) && typeof t.anchor === "number" && Number.isSafeInteger(t.anchor) && t.anchor >= 0 &&
    Array.isArray(t.ids) && t.ids.length > 0 && t.ids.every(id => typeof id === "string");
}

export interface Running {
  searchId: string;
  kind: ResultHeader["kind"];
  navigation: number;
  origin?: ScopeOrigin;
}

export function useResults(ready: boolean, navigationKey: string, sourceName: string | undefined, onFinished: (r: ResultHeader, activated: boolean) => void) {
  const toast = useApp((st) => st.toast);
  const [tabs, setTabs] = useState<ResultHeader[]>([]);
  const [temporary, setTemporary] = useState<TemporaryTab[] | null>(null);
  const [active, setActiveRaw] = useState<string>(BROWSE);
  const activeTemporary = temporary?.find(tab => tab.id === active);
  const activeResult = tabs.find(tab => tab.id === active);
  const view = useMemo(() => activeResult ? fixedView(activeResult)
    : restoreView(activeTemporary?.filters, activeTemporary?.anchor), [activeTemporary, activeResult]);
  const origin: ScopeOrigin | undefined = activeTemporary ? { kind: activeTemporary.kind, number: activeTemporary.number }
    : activeResult ? (activeResult.uiState as { scopeOrigin?: ScopeOrigin } | null)?.scopeOrigin
    : sourceName ? { kind: "source", name: sourceName } : undefined;
  const [running, setRunning] = useState<Running | null>(null);
  const restored = temporary !== null;
  const savedTabs = useRef<TemporaryTab[] | null>(null);
  const tabChosen = useRef(false);
  const starting = useRef(false);
  const runningRef = useRef<Running | null>(null);
  const position = JSON.stringify([active, view, navigationKey]);
  const activeRef = useRef(active);
  activeRef.current = active;
  // 途中离开又回到相同位置也算继续浏览，检索完成时不能抢回焦点。
  const navigation = useRef(0);
  useLayoutEffect(() => { navigation.current++; }, [position]);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  useEffect(() => {
    if (!ready || restored) return;
    let live = true;
    void Promise.all([call("results.list"), call("ui.get", { page: "library" })]).then(([list, ui]) => {
      if (!live) return;
      const saved = Array.isArray(ui.temporaryTabs) ? ui.temporaryTabs.filter(isTemporaryTab) : [];
      savedTabs.current = saved;
      setTemporary(saved);
      setTabs(current => [...list.filter(tab => !current.some(t => t.id === tab.id)), ...current]);
      const a = typeof ui.activeResult === "string" ? ui.activeResult : BROWSE;
      if (!tabChosen.current) setActiveRaw([...list, ...saved].some((h) => h.id === a) ? a : BROWSE);
    }, error => { if (live) showFailure(error); });
    return () => { live = false; };
  }, [ready, restored]);

  useEffect(() => {
    if (!temporary || temporary === savedTabs.current) return;
    savedTabs.current = temporary;
    void call("ui.set", { page: "library", key: "temporaryTabs", value: temporary }).catch(showFailure);
  }, [temporary]);

  // Keep the original query, scope and hits immutable. Only save the changed tab's UI.
  const previous = useRef(new Map<string, unknown>());
  useEffect(() => {
    const before = previous.current;
    previous.current = new Map(tabs.map(t => [t.id, t.uiState]));
    for (const { id, uiState } of tabs) {
      if (before.has(id) && before.get(id) !== uiState)
        void call("results.setUi", { id, uiState }).catch(showFailure);
    }
  }, [tabs]);

  const setActive = useCallback((id: string) => {
    tabChosen.current = true;
    setActiveRaw(id);
    void call("ui.set", { page: "library", key: "activeResult", value: id }).catch(showFailure);
  }, []);

  const openTemporary = (kind: TemporaryTab["kind"], ids: string[], lookup?: LookupSnapshot) => {
    const id = "temporary:" + crypto.randomUUID();
    const createdAt = new Date().toISOString();
    setTemporary(current => {
      if (!current) return current;
      const number = current.reduce((n, t) => t.kind === kind ? Math.max(n, t.number) : n, 0) + 1;
      return [...current, { id, kind, ids, ...lookup, number, createdAt, anchor: 0 }];
    });
    setActive(id);
    return id;
  };
  const updateView = (change: (current: SampleView) => SampleView) => {
    if (activeTemporary) {
      setTemporary(current => current && current.map(tab => {
        if (tab.id !== active) return tab;
        const old = restoreView(tab.filters, tab.anchor);
        const next = change(old);
        if (old === next) return tab;
        const { anchor, ...filters } = next;
        return { ...tab, anchor, filters };
      }));
    } else if (activeResult) {
      setTabs(current => current.map(tab => {
        if (tab.id !== active) return tab;
        const old = fixedView(tab);
        const listView = change(old);
        return old === listView ? tab : { ...tab, uiState: { ...(tab.uiState as object), listView } };
      }));
    }
  };

  const finish = (id: string, resultId?: string, error?: unknown) => {
    const current = runningRef.current;
    if (current?.searchId !== id) return;
    runningRef.current = null;
    setRunning(null);
    if (resultId) {
      void call("results.page", { id: resultId, offset: 0, limit: 1 }).then(({ result }) => {
        // Save only a display label. The search itself always reads the Core snapshot.
        if (current.origin) {
          const uiState = { ...(result.uiState as object), scopeOrigin: current.origin };
          result = { ...result, uiState };
          void call("results.setUi", { id: resultId, uiState }).catch(showFailure);
        }
        setTabs((ts) => [...ts.filter((x) => x.id !== resultId), result]);
        const activate = current.navigation === navigation.current;
        if (activate) setActive(resultId);
        finishedRef.current(result, activate);
      }, (e) => showFailure(e));
    } else if (error) {
      toast({ text: messageOf(error), tone: "error" });
    } else {
      toast({ text: t("search.cancelled") });
    }
  };

  const onSearch = (r: SearchFinished) => {
    if (r.status !== "running") finish(r.searchId, r.resultId ?? undefined, r.error);
  };
  useCoreEvent("search.finished", (d) => onSearch(d as SearchFinished));

  // Pronunciation uses the shared voice worker. Keep watching after the composer closes.
  const onJob = (job: JobSummary) => {
    if (job.kind !== "search.pronunciation" || !job.finished_at) return;
    const result = job.result as { resultId?: string } | null;
    finish(job.id, result?.resultId, job.error);
  };
  useJobFinished(running?.kind === "pronunciation" ? running.searchId : null, onJob);
  useEffect(() => {
    if (!running || running.kind === "pronunciation") return;
    void call("search.status", { searchId: running.searchId }).then(
      onSearch, error => finish(running.searchId, undefined, error),
    );
  }, [running]);

  const start = useCallback(
    async (run: () => Promise<{ searchId: string }>, kind: ResultHeader["kind"]) => {
      // 排队期间还没有可供取消的任务号，先挡住重复提交。
      if (starting.current || runningRef.current) return false;
      starting.current = true;
      const startedAt = ++navigation.current;
      try {
        const r = await run();
        const next = { searchId: r.searchId, kind, navigation: startedAt, origin };
        runningRef.current = next;
        setRunning(next);
        return true;
      } catch (e) {
        showFailure(e);
        return false;
      } finally {
        starting.current = false;
      }
    },
    [origin],
  );

  const pronounce = useCallback((params: PronunciationParams) =>
    start(async () => {
      const job = await call("search.pronunciation", { ...params, saveResult: true });
      return { searchId: job.id };
    }, "pronunciation"), [start]);

  const cancel = useCallback(() => {
    const r = runningRef.current;
    if (r?.kind === "pronunciation") void call("jobs.cancel", { id: r.searchId }).catch(showFailure);
    else if (r) void call("search.cancel", { searchId: r.searchId }).catch(showFailure);
  }, []);

  const close = useCallback(
    async (id: string) => {
      if (id.startsWith("temporary:")) {
        setTemporary(ts => ts && ts.filter(t => t.id !== id));
        if (activeRef.current === id) setActive(BROWSE);
        return;
      }
      try {
        await call("results.close", { id });
      } catch (e) {
        showFailure(e);
        return;
      }
      setTabs((ts) => ts.filter((x) => x.id !== id));
      if (activeRef.current === id) setActive(BROWSE);
    },
    [setActive],
  );

  const allTabs = [...tabs, ...(temporary ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return { tabs: allTabs, activeResult, origin, setTabs, active, setActive, running, start, pronounce, cancel, close,
    restored, activeTemporary, openTemporary, view, updateView };
}
