import { useCallback, useLayoutEffect, useRef, useState, type SetStateAction } from "react";
import { call, showFailure } from "../api/core";
import type { ResultPageParams, SampleFilter } from "../api/types";
import { t } from "../i18n";
import { useApp } from "../state/store";
import { PAGE } from "./libraryModel";

// Selection follows a tab and its filters across pages. A manual change or a
// second select-all supersedes in-flight work even within the same scope.
export function useLibrarySelection(key: string, samples: SampleFilter, result: ResultPageParams | null) {
  const [checked, update] = useState(() => new Set<string>());
  const generation = useRef(0);
  const setChecked = useCallback((change: SetStateAction<Set<string>>) => {
    generation.current++;
    update(change);
  }, []);
  const previous = useRef(key);
  useLayoutEffect(() => {
    if (previous.current !== key) {
      previous.current = key;
      if (checked.size) {
        useApp.getState().toast({ text: t("library.checkCleared", { n: checked.size }) });
        update(new Set());
      }
    }
    return () => { generation.current++; };
  }, [key, checked]);

  const checkAllMatching = async () => {
    const ticket = ++generation.current;
    try {
      if (!result) {
        const available = new Set(await call("samples.ids", samples));
        if (ticket !== generation.current) return;
        setChecked(samples.orderedIds ? new Set(samples.orderedIds.filter(id => available.has(id))) : available);
        return;
      }
      const ids = new Set<string>();
      for (let offset = 0; ; offset += PAGE) {
        const page = await call("results.page", { ...result, offset, limit: PAGE });
        if (ticket !== generation.current) return;
        for (const row of page.rows) {
          if (row.state !== "deleted" && row.state !== "changed" && row.sample && row.sampleId) ids.add(row.sampleId);
        }
        if (offset + PAGE >= page.total) break;
      }
      setChecked(ids);
    } catch (error) {
      if (ticket === generation.current) showFailure(error);
    }
  };
  return { checked, setChecked, checkAllMatching };
}
