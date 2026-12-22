import { fileGroup } from "../components/FileDrag";
import { AudioButton } from "../components/AudioButton";
import { audioFile } from "../state/audition";
import { useState } from "react";
import { BatchBar } from "../components/BatchBar";
import { Button } from "../components/Button";
import { Segmented } from "../components/Controls";
import { TextField } from "../components/Fields";
import { PagedTable } from "../components/PagedTable";
import { t } from "../i18n";
import { startAudition } from "../state/audition";
import { VoicebankScope } from "./VoicebankScope";
import type { WorkbenchProps, TrainingClip, ProjectPatch } from "./VoicebankTypes";
import s from "./Tools.module.css";

export function TargetPicker<K extends string>({ options, value, onChange }: { options: readonly K[]; value: K; onChange: (value: K) => void }) {
  return <Segmented label={t("voicebank.target")} value={value} onChange={onChange} wrap options={options.map((id) => ({ id, label: t(`voicebank.target.${id}`) }))} />;
}

export function CorpusWorkbench(props: WorkbenchProps) {
  const coverage = props.project.collectionCoverage;
  return <>
    <VoicebankScope {...props} />
    {coverage && <p className={s.hint} data-testid="voicebank-collection-coverage">{t("voicebank.collectionCoverage", { ...coverage })}</p>}
    <ClipTable {...props} />
  </>;
}

export function ClipTable({ project, busy, update, onEditing }: {
  project: Pick<WorkbenchProps["project"], "clips" | "version">;
  busy: boolean;
  update: (patch: Pick<ProjectPatch, "clip" | "clips">, version?: number) => Promise<WorkbenchProps["project"] | boolean | null>;
  onEditing?: (editing: boolean) => void;
}) {
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<{ id: string; version: number; speaker: string; text: string }>();
  const change = (ids: string[], excluded: boolean) => {
    void update({ clips: ids.map((id) => ({ id, excluded })) }).then((next) => {
      if (next) setChecked(new Set());
    });
  };
  const name = (c: TrainingClip) => c.text || c.speaker || c.id;
  const file = (c: TrainingClip) => audioFile(name(c), () => ({ assetId: c.assetId, start: c.start, end: c.end }));
  const selected = project.clips.filter((c) => checked.has(c.id));
  const finish = () => { setDraft(undefined); onEditing?.(false); };
  return <>
    {draft && <section className={s.section}>
      <div className={s.btns}>
        <TextField label={t("voicebank.text")} placeholder={t("voicebank.text")} value={draft.text}
          onChange={(text) => setDraft({ ...draft, text })} testId="voicebank-clip-text" />
        <TextField label={t("voicebank.speaker")} placeholder={t("voicebank.speaker")} value={draft.speaker}
          onChange={(speaker) => setDraft({ ...draft, speaker })} />
        <Button isDisabled={busy || draft.version !== project.version} data-testid="voicebank-clip-save" onPress={() => {
          const { version, ...clip } = draft;
          void update({ clip }, version).then((saved) => { if (saved) finish(); });
        }}>{t("common.save")}</Button>
        <Button variant="flat" onPress={finish}>{t("common.cancel")}</Button>
      </div>
      {draft.version !== project.version && <p>{t("voicebank.changed")}</p>}
    </section>}
    <BatchBar file={fileGroup(selected.map(file))} count={selected.length} onClear={() => setChecked(new Set())} items={[
      { id: "exclude", label: t("voicebank.excludeClip"), disabled: busy || !!draft, run: () => change([...checked], true) },
      { id: "restore", label: t("voicebank.restoreClip"), disabled: busy || !!draft, run: () => change([...checked], false) },
    ]} />
    <PagedTable pageSize={18} label={t("voicebank.clipTable")} rows={project.clips} testId="voicebank-clips"
      checked={checked} onChecked={setChecked} checkLabel={name} empty={t("voicebank.noClips")} columns={[
        { id: "text", label: t("voicebank.text"), isRowHeader: true, render: (c) =>
          <Button size="sm" variant="flat" isDisabled={busy || !!draft} data-testid="voicebank-clip" onPress={() => {
            onEditing?.(true);
            setDraft({ id: c.id, version: project.version, text: c.text, speaker: c.speaker });
          }}>
            <span data-user-data className={s.ellipsis}>{c.text || t("voicebank.addTranscript")}</span></Button> },
        { id: "speaker", label: t("voicebank.speaker"), render: (c) => <span data-user-data>{c.speaker || "—"}</span> },
        { id: "audio", label: t("voices.listen"), render: (c) =>
          <AudioButton file={file(c)}
            duration={t("voicebank.seconds", { n: Number((c.end-c.start).toFixed(3)) })}
            onPress={() => void startAudition({target:{kind:"voicebank",id:c.id}, name:name(c)},
              () => ({ assetId:c.assetId, start:c.start, end:c.end }))} /> },
        { id: "status", label: t("voicebank.status"), render: (c) => <div className={s.btns}>
          {c.stale && <span>{t("voicebank.stale")}</span>}
          {c.excluded && <span>{t("voicebank.excluded")}</span>}
          <Button size="sm" isDisabled={busy || !!draft} data-testid="voicebank-toggle" onPress={() => change([c.id], !c.excluded)}>
            {t(c.excluded ? "voicebank.restoreClip" : "voicebank.excludeClip")}</Button>
          {c.stale && <Button size="sm" isDisabled={busy} onPress={() => void update({ clip: { id: c.id, refresh: true } })}>
            {t("voicebank.refreshText")}</Button>}
        </div> },
      ]} />
  </>;
}
