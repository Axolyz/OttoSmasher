import { useCallback, useEffect, useRef, useState } from "react";
import { call, useCoreEvent } from "./core";
import type { JobSummary, StudioStatus } from "./types";

// 只在列模型成功后读取缓存。失败后显示错误，等用户重试或切换模式，避免反复启动坏掉的入口。
export function useStudioStatus(active: boolean) {
  const [status, setStatus] = useState<StudioStatus | null>(null);
  const generation = useRef(0);
  const load = useCallback(async (refresh = false) => {
    const id = ++generation.current;
    const next = await call("studio.status", { refresh });
    if (id === generation.current) setStatus(next);
  }, []);
  useEffect(() => {
    if (active) void load();
    else setStatus(null);
    return () => { generation.current++; };
  }, [active, load]);

  const listing = status?.listingJob;
  const finish = useCallback((job: JobSummary) => {
    if (!active || job.id !== listing || job.status === "queued" || job.status === "running") return;
    if (job.status === "succeeded") void load();
    else setStatus({ ok: false, error: job.error ?? { code: "job-interrupted", args: {} } });
  }, [active, listing, load]);
  useCoreEvent("job.updated", (data) => finish(data as JobSummary));
  useEffect(() => {
    // 小任务可能在订阅前已经结束。
    let current = true;
    if (listing) void call("jobs.get", { id: listing }).then(job => { if (current) finish(job); });
    return () => { current = false; };
  }, [listing, finish]);
  useCoreEvent("data.changed", (data) => {
    if (active && (data as Record<string, string[]>).setting) void load();
  });
  return { status, refresh: () => load(true) };
}
