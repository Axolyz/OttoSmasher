// 固定结果的标签（规格 04 §4.2.10、03 §3.4.4、UI_PLAN §2.1）：「浏览」+ 每次检索一个，可关闭、重启恢复（不重新检索）；
// 检索完成后加新标签；等待期间用户已继续浏览时，留在当前位置。
import { useCallback, useEffect, useRef, useState } from "react";
import { CoreFailure, call, useCoreEvent } from "../../api/core";
import type { ErrorWire, JobSummary, PronunciationParams, ResultHeader, SearchFinished } from "../../api/types";
import { errorText, t } from "../../i18n";
import { useApp } from "../../state/store";

export const BROWSE = "browse";

export interface Running {
  searchId: string;
  kind: ResultHeader["kind"];
  position: string;
}

export function useResults(ready: boolean, navigationKey: string, onFinished: (r: ResultHeader, activated: boolean) => void) {
  const toast = useApp((st) => st.toast);
  const [tabs, setTabs] = useState<ResultHeader[]>([]);
  const [active, setActiveRaw] = useState<string>(BROWSE);
  const [running, setRunning] = useState<Running | null>(null);
  const restored = useRef(false);
  const tabChosen = useRef(false);
  const runningRef = useRef<Running | null>(null);
  runningRef.current = running;
  const position = JSON.stringify([active, navigationKey]);
  const activeRef = useRef(active);
  activeRef.current = active;
  const currentPosition = useRef(position);
  currentPosition.current = position;
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  useEffect(() => {
    if (!ready || restored.current) return;
    restored.current = true;
    void Promise.all([call("results.list"), call("ui.get", { page: "library" })]).then(([list, ui]) => {
      setTabs(list);
      const a = typeof ui.activeResult === "string" ? ui.activeResult : BROWSE;
      if (!tabChosen.current) setActiveRaw(list.some((h) => h.id === a) ? a : BROWSE);
    });
  }, [ready]);

  const setActive = useCallback((id: string) => {
    tabChosen.current = true;
    setActiveRaw(id);
    void call("ui.set", { page: "library", key: "activeResult", value: id });
  }, []);

  const finish = (id: string, resultId?: string, error?: ErrorWire | null) => {
    const current = runningRef.current;
    if (current?.searchId !== id) return;
    runningRef.current = null;
    setRunning(null);
    if (resultId) {
      void call("results.page", { id: resultId, offset: 0, limit: 1 }).then(({ result }) => {
        setTabs((ts) => [...ts.filter((x) => x.id !== resultId), result]);
        const activate = current.position === currentPosition.current;
        if (activate) setActive(resultId);
        finishedRef.current(result, activate);
      }, (e) => toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" }));
    } else if (error) {
      toast({ text: errorText(error), tone: "error" });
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
  useCoreEvent("job.updated", (d) => onJob(d as JobSummary));
  useEffect(() => {
    if (!running) return;
    // A fast search can finish before React records its ID. Check once after
    // registration. finish() ignores duplicates and replies for other searches.
    const check = running.kind === "pronunciation"
      ? call("jobs.get", { id: running.searchId }).then(onJob)
      : call("search.status", { searchId: running.searchId }).then(onSearch);
    void check.catch((e) => {
      if (e instanceof CoreFailure) finish(running.searchId, undefined, e.wire);
    });
  }, [running]);

  const start = useCallback(
    async (run: () => Promise<{ searchId: string }>, kind: ResultHeader["kind"]) => {
      const position = currentPosition.current;
      try {
        const r = await run();
        setRunning({ searchId: r.searchId, kind, position });
        return true;
      } catch (e) {
        toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
        return false;
      }
    },
    [toast],
  );

  const pronounce = useCallback((params: PronunciationParams) =>
    start(async () => {
      const job = await call("search.pronunciation", { ...params, saveResult: true });
      return { searchId: job.id };
    }, "pronunciation"), [start]);

  const cancel = useCallback(() => {
    const r = runningRef.current;
    if (r?.kind === "pronunciation") void call("jobs.cancel", { id: r.searchId });
    else if (r) void call("search.cancel", { searchId: r.searchId });
  }, []);

  const close = useCallback(
    async (id: string) => {
      await call("results.close", { id });
      setTabs((ts) => ts.filter((x) => x.id !== id));
      if (activeRef.current === id) setActive(BROWSE);
    },
    [setActive],
  );

  return { tabs, active, setActive, running, start, pronounce, cancel, close };
}
