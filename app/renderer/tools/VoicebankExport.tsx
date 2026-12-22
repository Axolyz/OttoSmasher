import { AudioButton } from "../components/AudioButton";
import { audioFile, startAudition } from "../state/audition";
import { Download, FolderOpen } from "lucide-react";
import { useState } from "react";
import { call, type Result, useCoreEvent, useGeneration } from "../api/core";
import type { Commands, JobSummary } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Stats } from "../components/Controls";
import { PagedTable } from "../components/PagedTable";
import { hasKey, t } from "../i18n";
import { useApp } from "../state/store";
import { TargetPicker } from "./CorpusWorkbench";
import { reportError, TARGETS, type TrainingTarget, type VoicebankProject } from "./VoicebankTypes";
import s from "./Tools.module.css";

function reasonText(reason: string): string {
  if (hasKey(`reason.${reason}`)) return t(`reason.${reason}`);
  return t("voicebank.issue.unspecified", { issue: reason });
}

export function VoicebankExport({ project, target, onTarget, disabled, selection }: {
  project: Pick<VoicebankProject, "id" | "version" | "clips">;
  selection?: Omit<Commands["voicebanks.previewSelection"]["params"], "target">;
  target: TrainingTarget; onTarget: (target: TrainingTarget) => void; disabled: boolean }) {
  const [snapshot, setSnapshot] = useState<Result<"voicebanks.exportPreview"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [jobs, setJobs] = useState<Partial<Record<TrainingTarget, { version: number; job: JobSummary }>>>({});
  const setTasksOpen = useApp((state) => state.setTasksOpen);
  const nextRequest = useGeneration();
  const savedJob = jobs[target];
  const job = savedJob?.version === project.version ? savedJob.job : undefined;
  const preview = snapshot?.version === project.version && snapshot.target === target ? snapshot : null;
  const running = job && !job.finished_at;
  const path = job?.status === "succeeded" ? (job.result as { path?: unknown } | null)?.path : null;

  useCoreEvent("job.updated", (data) => {
    const changed = data as JobSummary;
    setJobs((previous) => {
      const owner = TARGETS.find((key) => previous[key]?.job.id === changed.id);
      const saved = owner && previous[owner];
      return owner && saved ? { ...previous, [owner]: { ...saved, job: changed } } : previous;
    });
  });
  const refresh = async () => {
    const current = nextRequest();
    setBusy(true);
    try {
      const value = selection ? await call("voicebanks.previewSelection", { ...selection, target })
        : await call("voicebanks.exportPreview", { id: project.id, version: project.version, target });
      if (current()) setSnapshot({ ...value, version: project.version });
    } catch (error) {
      if (current()) reportError(error);
    } finally {
      if (current()) setBusy(false);
    }
  };
  const exportPackage = async () => {
    if (!preview || preview.blockers.length || !preview.count) return;
    setBusy(true);
    try {
      const result = selection ? await call("voicebanks.exportSelection", { ...selection, target, token: preview.token })
        : await call("voicebanks.export", { id: project.id, version: project.version, target, token: preview.token });
      setJobs((previous) => ({ ...previous, [target]: { version: project.version, job: result } }));
      if (!selection) setTasksOpen(true);
      const latest = await call("jobs.get", { id: result.id });
      setJobs((previous) => previous[target]?.job.id === latest.id && !previous[target]?.job.finished_at
        ? { ...previous, [target]: { version: project.version, job: latest } } : previous);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  const label = (id: string) => project.clips.find((clip) => clip.id === id)?.text ?? id;

  return <section className={s.section} data-testid="voicebank-export">
    <h3>{t("voicebank.export")}</h3>
    <p className={s.hint}>{t("voicebank.exportCorpusHint")}</p>
    <TargetPicker options={TARGETS} value={target} onChange={onTarget} />
    <div className={s.btns}>
      <Button onPress={() => void refresh()} isDisabled={busy || Boolean(running) || disabled} data-testid="voicebank-preview">{t("voicebank.preview")}</Button>
      <Button variant="primary" icon={<Download />} isDisabled={busy || disabled || !preview?.count || Boolean(preview.blockers.length || running)} onPress={() => void exportPackage()} data-testid="voicebank-export-submit">{t("voicebank.submitExport")}</Button>
      {typeof path === "string" ? <Button icon={<FolderOpen />} onPress={() => void window.otto.files.reveal(path)}>{t("voicebank.revealExport")}</Button> : null}
    </div>
    {running ? <p className={s.hint} role="status">{t("voicebank.exportRunning")}</p> : null}
    {typeof path === "string" ? <p className={s.hint} role="status">{t("voicebank.exportDone")} <span data-user-data>{path}</span></p> : null}
    {job?.status === "failed" ? <Callout tone="bad">{t("voicebank.exportFailed")}</Callout> : null}
    {snapshot && !preview ? <Callout>{t("voicebank.previewChanged")}</Callout> : null}
    {preview ? <>
      <Stats items={[
        { n: preview.count, label: t("voicebank.exportReady"), testId: "voicebank-export-count" }, { n: preview.blockers.length, label: t("voicebank.blocked"), tone: "bad" },
        { n: preview.skipped.length, label: t("voicebank.skipped"), tone: "muted" },
      ]} />
      {preview.blockers.length > 0 ? <Callout tone="warn">{t("voicebank.blockedHint")}</Callout> : null}
      {preview.items.length > 0 ? <PagedTable label={t("voicebank.exportReady")} rows={preview.items} pageSize={20} columns={[
        { id: "item", label: t("voicebank.exportItem"), isRowHeader: true, render: (item) => <span lang="ja" data-user-data>{label(item.id)}</span> },
        { id: "speaker", label: t("voicebank.speaker"), render: (item) => <span data-user-data>{item.speaker}</span> },
        { id: "length", label: t("voicebank.duration"), render: (item) => {
          const clip = project.clips.find((c) => c.id === item.id);
          const duration = t("voicebank.seconds", { n: Number((item.end - item.start).toFixed(2)) });
          if (!clip) return duration;
          const prepare = () => ({ assetId: clip.assetId, start: item.start, end: item.end });
          const name = label(item.id);
          return <AudioButton file={audioFile(name, prepare)} duration={duration} onPress={() =>
            void startAudition({ target: { kind: "voicebank", id: item.id }, name }, prepare)} />;
        } },
      ]} /> : null}
      {preview.blockers.length + preview.skipped.length > 0 ? <PagedTable label={t("voicebank.exportDiagnostics")} pageSize={20}
        rows={[...preview.blockers.map((item, index) => ({ ...item, id: `block-${index}`, itemId: item.id, blocked: true })), ...preview.skipped.map((item, index) => ({ ...item, id: `skip-${index}`, itemId: item.id, blocked: false }))]}
        columns={[
          { id: "item", label: t("voicebank.exportItem"), isRowHeader: true, render: (item) => <span lang="ja" data-user-data>{label(item.itemId)}</span> },
          { id: "status", label: t("voicebank.status"), render: (item) => t(item.blocked ? "voicebank.blocked" : "voicebank.skipped") },
          { id: "reason", label: t("voicebank.reason"), render: (item) => reasonText(item.reason) },
        ]} /> : null}
    </> : null}
  </section>;
}
