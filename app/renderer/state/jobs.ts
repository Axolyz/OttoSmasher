import { useEffect, useRef } from "react";
import { create } from "zustand";
import { call, showFailure, useCoreEvent } from "../api/core";
import type { JobSummary } from "../api/types";
import { useApp } from "./store";

export const useJobs = create<JobSummary[]>(() => []);
export const activeCount = (jobs: JobSummary[]) => jobs.filter(j => j.status === "queued" || j.status === "running").length;

// 不让启动或清理后的列表请求覆盖在途进度。
export function useJobFeed() {
  const ready = useApp(st => st.core.state === "ready");
  const generation = useRef(0);
  const pending = useRef<Map<string, JobSummary> | null>(null);
  const load = async () => {
    const id = ++generation.current;
    const updates = pending.current = new Map<string, JobSummary>();
    try {
      const rows = await call("jobs.list");
      if (id !== generation.current) return;
      const merged = rows.map(row => updates.get(row.id) ?? row);
      for (const row of rows) updates.delete(row.id);
      useJobs.setState([...Array.from(updates.values()).reverse(), ...merged], true);
    } catch (e) {
      if (generation.current === id) showFailure(e);
    } finally {
      if (generation.current === id) pending.current = null;
    }
  };
  useCoreEvent("jobs.pruned", () => void load());
  useCoreEvent("job.updated", job => {
    pending.current?.set(job.id, job);
    useJobs.setState(rows => {
      const i = rows.findIndex(row => row.id === job.id);
      return i < 0 ? [job, ...rows] : rows.with(i, job);
    }, true);
  });
  useEffect(() => {
    if (ready) void load();
    else useJobs.setState([], true);
    return () => { generation.current++; pending.current = null; };
  }, [ready]);
}

// An event may precede registration of the job id. Read back only if absent.
export function useJobFinished(id: string | null | undefined, finish: (job: JobSummary) => void) {
  const callback = useRef(finish);
  callback.current = finish;
  const job = useJobs(rows => id ? rows.find(j => j.id === id) : undefined);
  const delivered = useRef<string | null>(null);
  useEffect(() => {
    if (!id) { delivered.current = null; return; }
    let live = true;
    const accept = (j: JobSummary) => {
      if (!live || j.id !== id || delivered.current === id || !j.finished_at) return;
      delivered.current = id;
      callback.current(j);
    };
    if (job) accept(job);
    else void call("jobs.get", { id }).then(accept, e => { if (live) showFailure(e); });
    return () => { live = false; };
  }, [id, job]);
}
