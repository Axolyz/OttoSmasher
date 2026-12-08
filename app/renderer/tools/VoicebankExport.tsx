import { Download, FolderOpen } from "lucide-react";
import { useState } from "react";
import { call, type Result, useCoreEvent, useGeneration } from "../api/core";
import type { JobSummary } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Checkbox, Stats } from "../components/Controls";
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

export function VoicebankExport({ project, target, onTarget, disabled }: { project: VoicebankProject; target: TrainingTarget; onTarget: (target: TrainingTarget) => void; disabled: boolean }) {
  const [partial, setPartial] = useState(false);
  const [snapshot, setSnapshot] = useState<{ partial: boolean; value: Result<"voicebanks.exportPreview"> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [jobs, setJobs] = useState<Partial<Record<"utau" | TrainingTarget, { version: number; job: JobSummary }>>>({});
  const setTasksOpen = useApp((state) => state.setTasksOpen);
  const nextRequest = useGeneration();
  const format = project.kind === "utau" ? "utau" : target;
  const savedJob = jobs[format];
  const job = savedJob?.version === project.version ? savedJob.job : undefined;
  const preview = snapshot && snapshot.value.version === project.version && snapshot.value.target === format && snapshot.partial === partial ? snapshot.value : null;
  const running = job && !job.finished_at;
  const path = job?.status === "succeeded" ? (job.result as { path?: unknown } | null)?.path : null;

  useCoreEvent("job.updated", (data) => {
    const changed = data as JobSummary;
    setJobs((previous) => {
      const owner = (["utau", ...TARGETS] as const).find((key) => previous[key]?.job.id === changed.id);
      const saved = owner && previous[owner];
      return owner && saved ? { ...previous, [owner]: { ...saved, job: changed } } : previous;
    });
  });
  const refresh = async () => {
    const current = nextRequest();
    setBusy(true);
    try {
      const value = await call("voicebanks.exportPreview", { id: project.id, version: project.version, target: format, partial });
      if (current()) setSnapshot({ partial, value });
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
      const result = await call("voicebanks.export", { id: project.id, version: project.version, target: format, partial, token: preview.token });
      setJobs((previous) => ({ ...previous, [format]: { version: project.version, job: result } }));
      setTasksOpen(true);
      const latest = await call("jobs.get", { id: result.id });
      setJobs((previous) => previous[format]?.job.id === latest.id && !previous[format]?.job.finished_at
        ? { ...previous, [format]: { version: project.version, job: latest } } : previous);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  const label = (id: string) => {
    const slot = project.slots.find((slot) => slot.id === id);
    if (slot) return `${slot.alias} · ${project.registers.find((register) => register.id === slot.registerId)?.name ?? slot.registerId}`;
    return project.clips.find((clip) => clip.id === id)?.text ?? id;
  };

  return <section className={s.section} data-testid="voicebank-export">
    <h3>{t("voicebank.export")}</h3>
    <p className={s.hint}>{t(project.kind === "utau" ? "voicebank.exportUtauHint" : "voicebank.exportCorpusHint")}</p>
    {project.kind === "corpus" ? <TargetPicker options={TARGETS} value={target} onChange={onTarget} /> : (
      <Checkbox label={t("voicebank.partial")} isSelected={partial} onChange={setPartial} testId="voicebank-partial">{t("voicebank.partial")}</Checkbox>
    )}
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
        { id: "length", label: t("voicebank.duration"), render: (item) => t("voicebank.seconds", { n: Number((item.end - item.start).toFixed(2)) }) },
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
