import { useEffect, useRef, useState, type RefObject } from "react";
import { call } from "../api/core";
import type { VoiceLibraryFilter, VoiceLibraryResults } from "../api/types";
import { report } from "./voiceLibrary";

const CHUNK = 40;

type Snapshot = {
  jobId: string;
  filter: VoiceLibraryFilter;
  previousFilter?: VoiceLibraryFilter;
  result: VoiceLibraryResults;
};

// A job snapshot is immutable. Edits change which rows it hides, hence the
// offsets. Keep the loaded prefix visible and rebuild it on a version change.
export function useCandidates(roleId: string, key: string, jobId: string | undefined, version: number | undefined,
  filter: VoiceLibraryFilter, displayed: RefObject<string | undefined>) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [failed, setFailed] = useState(false);
  const request = useRef<() => void>(() => {});
  const criteria = JSON.stringify(filter);
  useEffect(() => {
    if (!jobId) return;
    let active = true;
    let loading = false;
    const sameJob = snapshot?.jobId === jobId;
    const sameFilter = sameJob && JSON.stringify(snapshot.filter) === criteria;
    const previousFilter = sameJob ? sameFilter ? snapshot.previousFilter : snapshot.filter : undefined;
    const target = sameFilter ? snapshot.result.items.length : 0;
    let loaded: VoiceLibraryResults | undefined;
    const load = async () => {
      if (loading || !active || (loaded && loaded.items.length >= loaded.count)) return;
      loading = true;
      setFailed(false);
      try {
        do {
          const selected = displayed.current;
          const page = await call("voiceLibrary.results", {
            roleId, key, jobId, filter, offset: loaded?.items.length ?? 0, limit: CHUNK,
            ...(previousFilter ? { previousFilter } : {}), ...(selected ? { selected } : {}),
          });
          if (!active) return;
          loaded = loaded ? { ...page, items: [...loaded.items, ...page.items],
            newlyVisible: [...loaded.newlyVisible ?? [], ...page.newlyVisible ?? []] } : page;
          if (!page.items.length) break;
        } while (loaded.items.length < Math.min(target, loaded.count));
        setSnapshot({ jobId, filter, previousFilter, result: loaded });
      } catch (error) {
        if (active) { report(error); setFailed(true); }
      } finally { loading = false; }
    };
    const timer = setTimeout(() => {
      request.current = () => void load();
      void load();
    }, sameFilter ? 0 : 80);
    return () => { active = false; clearTimeout(timer); request.current = () => {}; };
  }, [roleId, key, jobId, version, criteria]); // eslint-disable-line react-hooks/exhaustive-deps
  return { result: snapshot?.jobId === jobId ? snapshot?.result : undefined, more: () => request.current(), failed };
}
