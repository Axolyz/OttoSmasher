import { useEffect, useRef, useState } from "react";
import { call, showFailure } from "../api/core";
import { usePageChanges, usePageRead } from "../api/pageRead";
import { useSnapshot } from "../api/useSnapshot";
import type { SampleFilter, SamplePage, SampleRow } from "../api/types";
import { useApp } from "../state/store";
import type { Direction, Sort } from "./libraryModel";

interface PageRequest<T> {
  scope: string | null;
  offset: number;
  limit: number;
  move: (anchor: number) => void;
  read: () => Promise<T>;
  timing?: "deferred" | "immediate";
}

// 浏览页、临时候选与固定结果共用。总数属于同一范围，行还必须属于当前页。
// 采样或检索的范围和排序由上层给出，翻页失败不能跨范围恢复。
export function usePagedRead<T extends { total: number }>({ scope, offset, limit, move, read, timing }: PageRequest<T>) {
  const refreshTick = useApp(st => st.refreshTick);
  const change = useRef(0);
  const { data: loaded, replace, update } = useSnapshot<{
    offset: number; limit: number; page: T; revision: number;
  }>(scope);
  const data = loaded?.limit === limit && loaded.offset === offset ? loaded.page : null;
  const key = scope === null ? null : JSON.stringify([scope, offset, limit, refreshTick]);
  const reload = usePageRead("library", key, async () => {
    const revision = change.current;
    const page = await read();
    return { page, revision };
  }, result => {
    const last = Math.max(0, Math.ceil(result.page.total / limit) - 1) * limit;
    if (offset > last) move(last);
    else replace({ offset, limit, ...result });
  }, error => {
    if (loaded?.limit === limit && loaded.offset !== offset) move(loaded.offset);
    showFailure(error);
  }, timing);
  return { data, total: loaded?.page.total ?? 0, reload, change, loaded, update };
}

interface BrowsePage {
  ready: boolean;
  query: SampleFilter;
  sort: Sort;
  direction: Direction;
  anchor: number;
  limit: number;
  setAnchor: (anchor: number) => void;
}

export function useBrowsePage({ ready, query, sort, direction, anchor, limit, setAnchor }: BrowsePage) {
  const visible = useApp(st => st.page === "library");
  const order = JSON.stringify([query, sort, direction]);
  const previous = useRef<string | null>(null);
  const reset = previous.current !== null && previous.current !== order;
  useEffect(() => {
    if (!ready) return;
    if (reset) setAnchor(0);
    previous.current = order;
  }, [ready, order, reset, setAnchor]);

  const offset = reset ? 0 : Math.floor(anchor / limit) * limit;
  const { data, total, reload: reloadBrowse, change, loaded, update } = usePagedRead<SamplePage>({
    scope: ready ? order : null, offset, limit, move: setAnchor, timing: "immediate",
    read: () => call("samples.list", { ...query, sort, direction, offset, limit }),
  });

  // 后台变化只更新已有行，不插入、删除或重排。整页读取期间发生的变化也要补上。
  const [revision, setRevision] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  usePageChanges("library", (d, resumed) => {
    if (!Object.keys(d).some(k => k !== "setting" && k !== "saved_filter")) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    // 译文和字幕候选会同时刷新浏览页与固定结果。
    if (d.translation || d.subtitle_candidates || d.setting?.some(k => k.startsWith("subtitle.translation_"))) return;
    if (resumed) return reloadBrowse();
    change.current++;
    timer.current = setTimeout(() => {
      timer.current = null;
      setRevision(change.current);
    }, 400);
  });
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEffect(() => {
    if (!ready || !visible || !data?.rows.length || !loaded || revision <= loaded.revision) return;
    let live = true;
    void call("samples.rows", { ids: data.rows.map(r => r.id) }).then(fresh => {
      if (!live) return;
      const byId = new Map(fresh.map(r => [r.id, r]));
      const rows = data.rows.map(r => byId.get(r.id) ?? r);
      update(cur => cur === loaded ? { ...cur, revision, page: { ...data, rows } } : cur);
    }, error => { if (live) showFailure(error); });
    return () => { live = false; };
  }, [ready, visible, data, loaded, revision, update]);

  const updateRows = (edit: (row: SampleRow) => SampleRow) =>
    update(cur => ({ ...cur, page: { ...cur.page, rows: cur.page.rows.map(edit) } }));
  return { data, offset, total, reloadBrowse, updateRows };
}
