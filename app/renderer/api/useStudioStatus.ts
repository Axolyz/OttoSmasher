import { useJobFinished } from "../state/jobs";
import { useCallback, useEffect, useState } from "react";
import { call, CoreFailure, showFailure, useCoreEvent, useGeneration } from "./core";
import type { JobSummary, StudioStatus } from "./types";

// 只在列模型成功后读取缓存。失败后显示错误，等用户重试或切换模式，避免反复启动坏掉的入口。
export function useStudioStatus(active: boolean) {
  const [status, setStatus] = useState<StudioStatus | null>(null);
  const next = useGeneration(active);
  const load = useCallback(async (refresh = false) => {
    const current = next();
    try {
      const result = await call("studio.status", { refresh });
      if (current()) setStatus(result);
    } catch (e) {
      if (!current()) return;
      setStatus({ ok: false, error: e instanceof CoreFailure ? e.wire : undefined });
      if (!(e instanceof CoreFailure)) showFailure(e);
    }
  }, [next]);
  useEffect(() => {
    if (active) void load();
    else setStatus(null);
  }, [active, load]);

  const listing = status?.listingJob;
  const finish = useCallback((job: JobSummary) => {
    if (!active || job.id !== listing || job.status === "queued" || job.status === "running") return;
    if (job.status === "succeeded") void load();
    else setStatus({ ok: false, error: job.error ?? { code: "job-interrupted", args: {} } });
  }, [active, listing, load]);
  useJobFinished(active ? listing : null, finish);
  useCoreEvent("data.changed", (data) => {
    if (active && (data as Record<string, string[]>).setting) void load();
  });
  return { status, refresh: () => load(true) };
}
