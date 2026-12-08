import { AudioLines, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { call, type Result, useCoreEvent } from "../api/core";
import type { JobSummary } from "../api/types";
import { BatchBar } from "../components/BatchBar";
import { Button } from "../components/Button";
import { Callout, EmptyState, Segmented, Stats } from "../components/Controls";
import { Select, TextArea, TextField, TimeField } from "../components/Fields";
import { ConfirmDialog } from "../components/Overlay";
import { PagedTable } from "../components/PagedTable";
import { SplitPane } from "../components/SplitPane";
import { t } from "../i18n";
import { issueText, reviewerLabel } from "./UtauWorkbench";
import { ReviewWave, type ReviewPhone } from "./VoicebankReview";
import type { TrainingClip, TrainingTarget, WorkbenchProps } from "./VoicebankTypes";
import { TARGETS, reportError } from "./VoicebankTypes";
import { useVoicebankDraft } from "./useVoicebankDraft";
import s from "./Tools.module.css";

export function TargetPicker<K extends string>({ options, value, onChange }: { options: readonly K[]; value: K; onChange: (value: K) => void }) {
  return <Segmented label={t("voicebank.target")} value={value} onChange={onChange} wrap options={options.map((id) => ({ id, label: t(`voicebank.target.${id}`) }))} />;
}

type BatchClips = NonNullable<Parameters<WorkbenchProps["update"]>[0]["clips"]>;
type Batch = { target: TrainingTarget; clips: BatchClips; preview: Result<"voicebanks.previewUpdate"> };
type Filter = "all" | "pending" | "issues" | "spot" | "excluded";

function clipStatus(clip: TrainingClip, target: TrainingTarget): string {
  if (clip.excluded) return t("voicebank.excluded");
  if (clip.stale) return t("voicebank.stale");
  if (clip.approvals[target]) return t("voicebank.approved");
  if (clip.issues.length) return t("voicebank.issueCount", { n: clip.issues.length });
  if (clip.spotCheck) return t("voicebank.spot");
  return t("voicebank.pending");
}

function matches(clip: TrainingClip, filter: Filter, target: TrainingTarget): boolean {
  switch (filter) {
    case "issues": return !clip.excluded && (clip.issues.length > 0 || clip.stale);
    case "spot": return !clip.excluded && clip.spotCheck;
    case "excluded": return clip.excluded;
    case "pending": return !clip.excluded && (!clip.approvals[target] || clip.stale);
    default: return true;
  }
}

export function CorpusWorkbench(props: WorkbenchProps & { target: TrainingTarget; onTarget: (target: TrainingTarget) => void }) {
  const { project, busy, target, onTarget, collect } = props;
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<Batch | null>(null);
  const [checking, setChecking] = useState(false);
  const [filter, setFilter] = useState<Filter>("pending");
  const [ratio, setRatio] = useState(0.39);
  const [activeId, setActive] = useState<string | null>(null);
  const [reset, setReset] = useState(0);
  const clips = project.clips.filter((clip) => matches(clip, filter, target));
  const eligible = (clip: TrainingClip) => !clip.excluded && !clip.stale && !clip.spotCheck &&
    !clip.issues.length && !clip.approvals[target] && !!clip.speaker && (target === "so-vits-svc" || !!clip.text);
  const eligibleChecked = clips.filter((clip) => checked.has(clip.id) && eligible(clip));
  const changeTarget = (target: TrainingTarget) => {
    setChecked(new Set());
    onTarget(target);
  };
  const previewBatch = async () => {
    if (!eligibleChecked.length || checking) return;
    const clips = eligibleChecked.map((clip) => ({ id: clip.id, target, approve: true }));
    setChecking(true);
    try {
      const preview = await call("voicebanks.previewUpdate", { id: project.id, version: project.version, clips });
      setBatch({ target, clips, preview });
    } catch (error) {
      reportError(error);
    } finally {
      setChecking(false);
    }
  };
  const adoptBatch = () => {
    if (!batch) return;
    void props.update({ clips: batch.clips, previewToken: batch.preview.token }, batch.preview.version).then((next) => {
      if (next) {
        setChecked(new Set());
        setBatch(null);
      }
    });
  };
  const selected = project.clips.find((clip) => clip.id === activeId);
  const approved = project.clips.filter((clip) => !clip.excluded && !clip.stale && clip.approvals[target]).length;
  const pending = project.clips.filter((clip) => matches(clip, "pending", target)).length;
  const nextClip = () => {
    const order = project.clips;
    const index = order.findIndex((clip) => clip.id === activeId);
    const pending = (clip: TrainingClip) => clip.id !== activeId && matches(clip, "pending", target) && matches(clip, filter, target);
    const next = order.slice(index + 1).find(pending) ?? order.find(pending);
    if (next) setActive(next.id);
  };
  return <>
    <div className={s.toolbar}>
      <div className={s.btns}>
        <Button variant="primary" icon={<AudioLines />} isDisabled={busy} onPress={collect} data-testid="voicebank-collect">{t("voicebank.collect")}</Button>
        <TargetPicker options={TARGETS} value={target} onChange={changeTarget} />
      </div>
      <Stats items={[{ n: approved, label: t("voicebank.approved") }, { n: pending, label: t("voicebank.pending") }]} />
    </div>
    <CorpusCoverage project={project} />
    <div className={s.btns}>
      <Segmented label={t("voicebank.showClips")} size="sm" value={filter} wrap onChange={(next) => { setFilter(next); setChecked(new Set()); }} options={([
        ["pending", "pending"], ["issues", "issues"], ["spot", "spot"], ["excluded", "excluded"], ["all", "all"],
      ] as const).map(([id, label]) => ({ id, label: t(`voicebank.${label}`) }))} />
    </div>
    <SplitPane ratio={ratio} onRatio={setRatio} label={t("voicebank.splitter")}
      left={<div className={s.corpusList}>
        <PagedTable pageSize={18} label={t("voicebank.clipTable")} rows={clips} empty={t("voicebank.noClips")} testId="voicebank-clips"
          checked={checked} onChecked={setChecked} isSelectable={eligible} fadeUnselectable={false} checkLabel={(clip) => clip.text || clip.speaker} columns={[
        { id: "text", label: t("voicebank.text"), isRowHeader: true, render: (clip) => (
          <Button size="sm" variant={clip.id === activeId ? "primary" : "flat"} onPress={() => setActive(clip.id)} data-testid="voicebank-clip">
            <span data-user-data lang="ja" className={s.ellipsis}>{clip.text}</span>
          </Button>
        ) },
        { id: "speaker", label: t("voicebank.speaker"), render: (clip) => <span data-user-data>{clip.speaker}</span> },
        { id: "status", label: t("voicebank.status"), render: (clip) => clipStatus(clip, target) },
      ]} />
        <BatchBar count={eligibleChecked.length} onClear={() => setChecked(new Set())} testId="voicebank-batch"
          items={[{ id: "approve", label: t("voicebank.batchApprove"), disabled: busy || checking, run: () => void previewBatch() }]} />
      </div>}
      right={<section className={s.regions}>
        {selected ? <ClipReview key={`${selected.id}:${target}:${reset}`} {...props} clip={selected} onSaved={(advance) => {
          setReset((value) => value + 1);
          if (advance) nextClip();
        }} onReload={() => setReset((value) => value + 1)} /> : <EmptyState size="inline" title={t("voicebank.clipPrompt")} body={t("voicebank.clipPromptHint")} />}
      </section>}
    />
    <ConfirmDialog isOpen={batch !== null} title={t("voicebank.batchApprove")} confirmLabel={t("voicebank.batchConfirm")}
      busy={busy} confirmDisabled={batch?.preview.version !== project.version} onConfirm={adoptBatch}
      onClose={() => setBatch(null)} testId="voicebank-batch-confirm">
      {batch ? <p>{t("voicebank.batchSummary", { n: batch.clips.length, target: t(`voicebank.target.${batch.target}`) })}</p> : null}
      {batch && batch.preview.version !== project.version ? <p>{t("voicebank.previewChanged")}</p> : null}
    </ConfirmDialog>
  </>;
}

export function CorpusCoverage({ project }: Pick<WorkbenchProps, "project">) {
  return project.collectionCoverage ? <p className={s.hint} data-testid="voicebank-collection-coverage">
    {t("voicebank.collectionCoverage", { ...project.collectionCoverage })}
  </p> : null;
}

function ClipReview({ project, busy, update, clip, target, onSaved, onReload }: WorkbenchProps & {
  clip: TrainingClip; target: TrainingTarget; onSaved: (advance: boolean) => void; onReload: () => void;
}) {
  const [baseline] = useState(clip);
  const baselineKey = JSON.stringify(baseline);
  const changedExternally = JSON.stringify(clip) !== baselineKey;
  const draft = useVoicebankDraft(`voicebank.${project.id}.corpus.${clip.id}.${target}`, baselineKey, {
    range: { a: baseline.start, b: baseline.end }, text: baseline.text, speaker: baseline.speaker,
    phones: baseline.phones, validation: baseline.validation ?? null,
  });
  const { range, text, speaker, phones, validation } = draft.value;
  const [focus, setFocus] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [job, setJob] = useState<JobSummary | null>(null);
  const [proposal, setProposal] = useState<Result<"voicebanks.realignResults"> | null>(null);
  const align = target === "diffsinger";
  const editing = draft.ready && !busy && !changedExternally && !clip.stale && !clip.excluded;
  const approval = clip.approvals[target];
  const rangeChanged = range.a !== clip.start || range.b !== clip.end;
  const splitChanged = align && validation !== (clip.validation ?? null);
  const phonesChanged = phones !== clip.phones && JSON.stringify(phones) !== JSON.stringify(clip.phones);
  const dirty = rangeChanged || text.trim() !== clip.text || speaker.trim() !== clip.speaker || phonesChanged || splitChanged;

  useCoreEvent("job.updated", (data) => {
    const update = data as JobSummary;
    if (update.id === jobId) setJob(update);
  });
  useEffect(() => {
    if (!jobId) return;
    let active = true;
    void call("jobs.get", { id: jobId }).then((job) => { if (active) setJob((current) => current?.id === jobId ? current : job); }, reportError);
    return () => { active = false; };
  }, [jobId]);
  useEffect(() => {
    if (!jobId || job?.status !== "succeeded") return;
    let active = true;
    void call("voicebanks.realignResults", { id: project.id, jobId }).then((suggestion) => {
      if (active) setProposal(suggestion);
    }, reportError);
    return () => { active = false; };
  }, [jobId, job?.status, project.id]);

  const save = (approve?: boolean, excluded?: boolean) => {
    const reset = approve === false || excluded !== undefined;
    const patch = {
      id: clip.id,
      target,
      ...(!reset && rangeChanged ? { start: range.a, end: range.b } : {}),
      ...(!reset && text.trim() !== clip.text ? { text: text.trim() } : {}),
      ...(!reset && speaker.trim() !== clip.speaker ? { speaker: speaker.trim() } : {}),
      ...(!reset && align && phonesChanged ? { phones } : {}),
      ...(!reset && splitChanged ? { validation } : {}),
      ...(approve === undefined ? {} : { approve }),
      ...(excluded === undefined ? {} : { excluded }),
    };
    void update({ clip: patch }, project.version).then((next) => {
      if (next) {
        draft.discard();
        onSaved(approve === true || excluded === true);
      }
    });
  };
  const requestAlignment = async () => {
    setStarting(true);
    try {
      const job = await call("voicebanks.realign", { id: project.id, version: project.version, clipId: clip.id });
      setJob(null);
      setJobId(job.id);
      setProposal(null);
    } catch (error) {
      reportError(error);
    } finally {
      setStarting(false);
    }
  };
  const applyAlignment = () => {
    if (!jobId || !proposal || proposal.stale) return;
    void update({ clip: { id: clip.id, alignmentJobId: jobId, target } }, project.version).then((next) => {
      if (next) {
        draft.discard();
        onSaved(false);
      }
    });
  };
  const replacePhones = (next: ReviewPhone[]) => {
    draft.patch({ phones: next.map((phone, index) => ({ ...phones[index], ...phone })) });
    setProposal(null);
  };
  const index = focus === null ? -1 : Number(focus);
  const active = phones[index];
  const patchPhone = (patch: Partial<ReviewPhone>) => {
    draft.patch({ phones: phones.map((row, i) => i === index ? { ...row, ...patch } : row) });
    setProposal(null);
  };
  const splitPhone = () => {
    if (!active) return;
    const boundary = (active.start + active.end) / 2;
    draft.patch({ phones: [...phones.slice(0, index), { ...active, end: boundary }, { ...active, start: boundary }, ...phones.slice(index + 1)] });
    setProposal(null);
  };
  const mergePhone = () => {
    const next = phones[index + 1];
    if (!active || !next) return;
    draft.patch({ phones: [...phones.slice(0, index), { ...active, end: next.end }, ...phones.slice(index + 2)] });
    setProposal(null);
  };
  const process = starting || job?.status === "running" || job?.status === "queued" || (jobId !== null && job === null);
  const valid = Boolean(speaker.trim() && (target === "so-vits-svc" || text.trim()) &&
    (!align || phones.every((phone, i) => /^\S+$/u.test(phone.label) && phone.start >= range.a &&
      phone.start < phone.end && phone.end <= range.b && (!i || phone.start + 1e-6 >= phones[i - 1]!.end))));
  const setClipRange = (next: typeof range) => {
    if (align && phones.some((phone) => phone.start < next.a || phone.end > next.b)) {
      const clipped = phones.map((phone) => ({ ...phone, start: Math.max(next.a, phone.start), end: Math.min(next.b, phone.end) })).filter((phone) => phone.end > phone.start);
      draft.patch({ range: next, phones: clipped });
      setFocus(null);
    } else {
      draft.patch({ range: next });
    }
    setProposal(null);
  };

  return <>
    <div className={s.toolbar}>
      <h3 lang="ja" data-user-data>{clip.text}</h3>
      {(changedExternally || clip.stale || dirty) ? <Button size="sm" icon={<RotateCcw />} onPress={() => {
        draft.discard();
        onReload();
      }}>{t(changedExternally || clip.stale ? "voicebank.resetDraft" : "voicebank.discardDraft")}</Button> : null}
    </div>
    {changedExternally ? <Callout tone="warn">{t("voicebank.changed")}</Callout> : null}
    {clip.stale ? <Callout tone="warn">
      <div className={s.btns}><span>{t("voicebank.clipStale")}</span><Button size="sm" isDisabled={busy} onPress={() => {
        void update({ clip: { id: clip.id, refresh: true } }, project.version).then((next) => {
          if (next) {
            draft.discard();
            onSaved(false);
          }
        });
      }}>{t("voicebank.refreshClip")}</Button></div>
    </Callout> : null}
    {clip.issues.length ? <Callout tone="warn"><ul>{clip.issues.map((issue) => <li key={issue}>{issueText(issue)}</li>)}</ul></Callout> : null}
    {clip.spotCheck ? <p className={s.hint}>{t("voicebank.spotHint")}</p> : null}
    {approval ? <p className={s.hint}>{reviewerLabel(approval.actor, approval.session)}</p> : null}
    {dirty && editing ? <p className={s.hint}>{t("voicebank.localDraft")}</p> : null}
    <ReviewWave region={{ ...clip, name: clip.text }} range={range} context={[clip.original.start, clip.original.end]}
      rangeDisabled={!editing} onRange={setClipRange}
      phones={phones}
      reference={proposal?.phones ?? (compare ? clip.original.phones : undefined)}
      referenceLabel={proposal ? t("voicebank.proposal") : t("voicebank.original")}
      phoneFocus={focus ?? undefined} onPhoneFocus={align ? setFocus : undefined} onPhones={align && editing ? replacePhones : undefined} />
    <div className={s.fields}>
      <div>
        <span>{t("voicebank.text")}</span>
        {editing ? <TextArea label={t("voicebank.text")} rows={2} value={text} lang="ja" onChange={(text) => { draft.patch({ text }); setProposal(null); }} testId="voicebank-clip-text" /> : <p lang="ja" data-user-data>{text}</p>}
      </div>
      <div><span>{t("voicebank.speaker")}</span><TextField label={t("voicebank.speaker")} value={speaker} isDisabled={!editing} onChange={(speaker) => draft.patch({ speaker })} /></div>
    </div>
    {align ? <section className={s.section}>
      <div className={s.toolbar}>
        <h4>{t("voicebank.phones")}</h4>
        <Select label={t("voicebank.dataSplit")} prefix={t("voicebank.dataSplit")}
          value={validation === null ? "auto" : validation ? "validation" : "training"}
          onChange={(split) => draft.patch({ validation: split === "auto" ? null : split === "validation" })}
          options={[
            { id: "auto", label: t("voicebank.splitAuto") }, { id: "training", label: t("voicebank.splitTraining") },
            { id: "validation", label: t("voicebank.splitValidation") },
          ]} isDisabled={!editing} testId="voicebank-validation" />
      </div>
      <div className={s.btns}>
        <Button size="sm" isDisabled={!editing || process || dirty} onPress={() => void requestAlignment()} data-testid="voicebank-realign">{t(process ? "voicebank.realigning" : "voicebank.realign")}</Button>
        {proposal ? null : <Button size="sm" variant="flat" onPress={() => setCompare((value) => !value)}>{t(compare ? "voicebank.hideOriginal" : "voicebank.compareOriginal")}</Button>}
      </div>
      {proposal ? <Callout tone={proposal.stale ? "warn" : "info"}>
        <div className={s.btns}>
          <span>{t(proposal.stale ? "voicebank.proposalStale" : "voicebank.proposalHint")}</span>
          <Button size="sm" isDisabled={!editing || proposal.stale || dirty} onPress={applyAlignment} data-testid="voicebank-apply-proposal">{t("voicebank.acceptAlignment")}</Button>
          <Button size="sm" variant="flat" onPress={() => setProposal(null)}>{t("voicebank.discardAlignment")}</Button>
        </div>
      </Callout> : null}
      {job?.status === "failed" ? <Callout tone="bad">{t("voicebank.realignFailed")}</Callout> : null}
      <div className={s.phoneButtons}>
        {phones.map((phone, i) => <Button size="sm" key={i} variant={i === index ? "primary" : "flat"} aria-label={t("voicebank.phoneNumber", { phone: phone.label, n: i + 1 })} onPress={() => setFocus(String(i))}>
          <span className="mono" data-user-data>{phone.label}</span>
        </Button>)}
      </div>
      {active ? <div className={s.btns}>
        <TextField label={t("voicebank.phoneLabel")} value={active.label} isDisabled={!editing} onChange={(label) => patchPhone({ label })} testId="voicebank-phone-label" />
        <TimeField label={t("voicebank.start")} value={active.start} isDisabled={!editing} onCommit={(start) => {
          if (start < range.a || start >= active.end || start < (phones[index - 1]?.end ?? range.a)) return false;
          patchPhone({ start }); return true;
        }} />
        <TimeField label={t("voicebank.end")} value={active.end} isDisabled={!editing} onCommit={(end) => {
          if (end > range.b || end <= active.start || end > (phones[index + 1]?.start ?? range.b)) return false;
          patchPhone({ end }); return true;
        }} />
        <Button size="sm" isDisabled={!editing} onPress={splitPhone} data-testid="voicebank-phone-split">{t("voicebank.splitPhone")}</Button>
        <Button size="sm" isDisabled={!editing || index === phones.length - 1} onPress={mergePhone} data-testid="voicebank-phone-merge">{t("voicebank.mergePhone")}</Button>
      </div> : <p className={s.hint}>{t("voicebank.choosePhone")}</p>}
    </section> : null}
    <div className={s.btns}>
      <Button isDisabled={!editing || !dirty} onPress={() => save()} data-testid="voicebank-clip-save">{t("voicebank.saveDraft")}</Button>
      <Button variant="primary" isDisabled={!editing || !valid} onPress={() => save(true)} data-testid="voicebank-clip-approve">{t("voicebank.approveNext")}</Button>
      {approval ? <Button variant="flat" isDisabled={!editing} onPress={() => save(false)}>{t("voicebank.unapprove")}</Button> : null}
      <Button variant="flat" isDisabled={busy || changedExternally} onPress={() => save(undefined, !clip.excluded)}>{t(clip.excluded ? "voicebank.restoreClip" : "voicebank.excludeClip")}</Button>
    </div>
  </>;
}
