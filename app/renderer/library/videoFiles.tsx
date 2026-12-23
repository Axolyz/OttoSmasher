// DECISIONS §10. Prepare the same encoded clip for a held drag or a later drag from the dock.
import type { ReactNode } from "react";
import { call, CoreFailure, showFailure } from "../api/core";
import type { JobSummary, SampleRow, VideoExportStarted } from "../api/types";
import { FileDrag, type AudioFile } from "../components/FileDrag";
import { t } from "../i18n";
import { Delivery } from "../state/delivery";
import { useJobs } from "../state/jobs";
import { exportVideoClip, reserveVideo, rhythmOptions, sampleSound } from "../state/sound";
import { useApp } from "../state/store";
import type { AuditionOpts } from "./libraryModel";

async function completed(job: JobSummary): Promise<string> {
  const finished = () => useJobs.getState().find(j => j.id === job.id && j.finished_at);
  while (!job.finished_at) {
    await new Promise(resolve => setTimeout(resolve, 160));
    job = finished() ?? await call("jobs.get", { id: job.id });
  }
  if (job.error) throw new CoreFailure(job.error);
  const result = job.result as { path?: string } | null;
  if (job.status !== "succeeded" || !result?.path) throw new Error(t("video.interrupted"));
  return result.path;
}

async function videoPath(result: VideoExportStarted, signal?: AbortSignal) {
  if (result.path) return result.path;
  const job = result.job;
  if (!job) throw new Error(t("video.interrupted"));
  const abort = () => {
    if (signal?.reason === "escape" && !result.shared) void call("video.cancelDrag", { id: job.id }).catch(showFailure);
  };
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  try { return await completed(job); }
  finally { signal?.removeEventListener("abort", abort); }
}

export async function exportVideos(ids: string[]) {
  const publish = reserveVideo();
  const { toast } = useApp.getState();
  const pending: Promise<string | null>[] = [];
  const failed = (e: unknown) => { showFailure(e); return null; };
  const session = new Delivery(ids.length > 1);
  let queued = 0;
  for (const id of ids) {
    try {
      const result = await exportVideoClip(sampleSound(id, "original"), { delivery: "group" }, publish, session);
      if (result.job) queued++;
      pending.push(videoPath(result).catch(failed));
    } catch (e) { failed(e); }
  }
  if (queued) toast({ text: t("video.queuedN", { n: queued }) });
  const paths = (await Promise.all(pending)).filter((p): p is string => !!p);
  publish(paths);
  toast({ text: t("video.groupDone", { n: paths.length, skipped: ids.length - paths.length }),
    action: paths.length ? { label: t("sources.reveal"), run: () => void window.otto.files.reveal(paths[0]!) } : undefined });
}

export function VideoDrag({ row, range, opts, disabled, onMenu, onBind, children }: {
  range?: { start: number; end: number }; row: SampleRow; opts?: AuditionOpts; disabled?: boolean; onBind: () => void;
  onMenu?: (point: { clientX: number; clientY: number }) => void; children: ReactNode;
}) {
  const stretch = row.nature === "speech" || row.nature === "unclassified";
  const file: AudioFile = async (_, e) => {
    const publish = reserveVideo();
    const version = e?.right ? "stretched" as const : "original" as const;
    const target = range ? { kind: "range" as const, assetId: row.asset_id, sampleId: row.id, start: range.start,
      end: range.end, version, ...rhythmOptions(opts) } : sampleSound(row.id, version, opts);
    const signal = e?.signal;
    try {
      const result = await exportVideoClip(target, { delivery: "drag", picture: "synced", audio: true }, publish);
      const path = await videoPath(result, signal);
      if (signal?.reason !== "escape") publish([path]);
      return [path];
    } catch (error) {
      if (error instanceof CoreFailure && error.wire.code === "visual-none" && signal?.reason !== "escape") {
        useApp.getState().toast({ text: t("error.visual-none"), action: { label: t("visual.menu"), run: onBind } });
      } else if (signal?.aborted && signal.reason !== "escape") showFailure(error);
      throw error;
    }
  };
  if (disabled) return <>{children}</>;
  return <FileDrag file={file} inline={!!range} testId={range ? "cut-video-drag" : undefined} secondary={stretch ? onMenu ?? (() => {}) : undefined}
    releaseHint={t("video.released")} title={t(stretch ? "video.dragBoth" : "video.dragOriginal")}>{children}</FileDrag>;
}
