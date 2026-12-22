import { AudioButton } from "../components/AudioButton";
import { ArrowLeft, Layers2, Plus, Search, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { call, useCoreEvent, useGeneration } from "../api/core";
import type {
  JobSummary, VoiceLibraryEdit, VoiceLibraryEntry, VoiceLibraryRaw,
  VoiceLibraryRole, VoiceLibraryTake,
} from "../api/types";
import { Button } from "../components/Button";
import { Callout, EmptyState } from "../components/Controls";
import { Switch } from "../components/Fields";
import { t } from "../i18n";
import { stopAudition, useAudition } from "../state/audition";
import { useApp } from "../state/store";
import { CellSearch, type CandidateSettings } from "./CandidateFilters";
import { useCandidates } from "./useCandidates";
import { AnchoredPanel } from "../components/Panel";
import { SplitPane } from "../components/SplitPane";
import { DragSurface, useVoiceDrag } from "./VoiceDrag";
import { AssemblyEditor, ManualRecording } from "./VoiceEditors";
import { playVoice, RecordingWave, type WaveActions } from "./VoiceRecordingWave";
import { label, notes, report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

type Tab = "saved" | "candidates" | "excluded";
type Choice = { id: string; take: VoiceLibraryTake } | { id: string; raw: VoiceLibraryRaw; jobId: string };
type Edit = Omit<VoiceLibraryEdit, "roleId" | "key" | "version">;

export function VoiceCell({ autoListen, setAutoListen, role, cell, retired, refresh, settings, changeFilters, legend, suggestions, listRatio, resizeList }: {
  suggestions?: number; listRatio: number; resizeList: (ratio: number) => void;
  autoListen: boolean; setAutoListen: (value: boolean) => void;
  legend: ReactNode; role: VoiceLibraryRole; cell: string; retired: boolean; refresh: () => void;
  settings: CandidateSettings; changeFilters: (value: CandidateSettings) => void;
}) {
  const drags = useVoiceDrag();
  const [entry, setEntry] = useState<VoiceLibraryEntry | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const [preview, setPreview] = useState<{ id: string; mode: "cut" | "context" } | null>(null);
  const wave = useRef<WaveActions>(null);
  const list = useRef<HTMLDivElement>(null);
  const focusRow = useRef(false);
  const [editor, setEditor] = useState<"manual" | "assembly" | null>(null);
  const [busy, setBusy] = useState(false);
  const [rescanJob, setRescanJob] = useState<string | null>(null);
  const displayed = useRef<string | undefined>(undefined);
  const next = useGeneration();
  const picked = drags.picks[cell]?.recording.takeId;
  const ref = { roleId: role.id, key: cell };
  const draftPage = `voiceLibrary.${role.id}.${cell}`;
  const reload = () => {
    const current = next();
    void call("voiceLibrary.entry", ref).then((value) => {
      if (current()) setEntry((old) => !old || value.version >= old.version ? value : old);
    }, report);
  };
  useEffect(() => {
    reload();
  }, [role.id, cell]); // eslint-disable-line react-hooks/exhaustive-deps
  const select = (id: string) => {
    setSelection(id);
    setEditor(null);
  };
  useCoreEvent("voiceLibrary.changed", (data) => {
    const e = data as { id: string; key?: string };
    if (e.id === role.id && (!e.key || e.key === cell)) reload();
  });
  useCoreEvent("job.updated", (data) => {
    const job = data as JobSummary;
    if (job.finished_at && job.id === rescanJob) setRescanJob(null);
    if (job.kind === "voiceLibrary.search" && job.affects.voiceLibrary?.includes(role.id) && (job.finished_at || job.status === "queued")) reload();
  });
  const job = entry?.current;
  const jobId = job?.id;
  const savedFilter = settings.cellFilters?.[cell] ?? settings.filter ?? job?.options ?? {};
  // Older UI settings could select pitch alone even when a duration was present.
  const criteria = savedFilter.ranking === "pitch" ? { ...savedFilter, ranking: "target" as const } : savedFilter;
  const view = tab ?? (entry?.takes.length ? "saved" : "candidates");
  const { result, more, failed } = useCandidates(role.id, cell, view === "candidates" ? jobId : undefined, entry?.version, criteria, displayed);
  const hidden = new Set([...(entry?.takes ?? []).map((x) => x.raw?.id), ...(entry?.excluded ?? []).map((x) => x.id)]);
  const choices: Choice[] = view === "saved" ? (entry?.takes ?? []).map((take) => ({ id: take.id, take }))
    : view === "candidates" && jobId ? (result?.items ?? []).filter((r) => !hidden.has(r.id)).map((raw) => ({ id: raw.id, raw, jobId })) : [];
  const canLoad = view === "candidates" && result && result.count > result.items.length;
  const selected = view === "saved" ? picked : selection ?? displayed.current;
  const pinned = view === "candidates" && jobId && result?.selected && result.selected.id === selected && !hidden.has(selected)
    ? { raw: result.selected, id: selected, jobId } : undefined;
  const choice: Choice | undefined = choices.find((c) => c.id === selected) ?? pinned ?? choices[0];
  displayed.current = choice?.id;
  const index = choices.findIndex((c) => c.id === choice?.id);
  useEffect(() => () => {
    const target = useAudition.getState().current?.request.target;
    if (target?.kind === "voiceLibrary" && target.id === choice?.id) stopAudition();
  }, [choice?.id]);
  const take = choice && "take" in choice ? choice.take : null;
  const raw = choice ? "raw" in choice ? choice.raw : choice.take.raw : null;
  const candidate = choice && "jobId" in choice ? { jobId: choice.jobId, candidateId: choice.raw.id } : undefined;
  const changeTab = (value: Tab) => {
    setTab(value);
    setEditor(null);
    setSelection(null);
    displayed.current = undefined;
    setPreview(null);
  };
  const recording = (c: Choice) => "take" in c ? { ...ref, takeId: c.id, revision: c.take.revision }
    : { ...ref, candidate: { jobId: c.jobId, candidateId: c.id } };
  const remember = (c: Choice) => {
    if (!("take" in c)) return;
    const sound = c.take.raw;
    const name = [sound?.name ?? t("voices.assembled"), sound?.midi != null && notes(sound.midi),
      sound && sound.sourceStart.toFixed(3) + "s", "#" + c.id.slice(0, 6)].filter(Boolean).join(" · ");
    drags.remember(cell, { recording: recording(c), name,
      draftPage: sound ? `${draftPage}.recording.${sound.id}` : `${draftPage}.assembly.${c.id}`,
      base: String(c.take.revision) });
  };
  const navigate = (c: Choice, listen: boolean, focus = false, explicit = true) => {
    if (explicit) remember(c);
    if (focus) focusRow.current = true;
    select(c.id);
    if (!listen) setPreview(null);
    else if ("take" in c && !c.take.raw) {
      setPreview(null);
      void playVoice({ ...ref, takeId: c.id }, c.id, label(cell));
    } else setPreview({ id: c.id, mode: "cut" });
  };
  useEffect(() => {
    if (focusRow.current && choice) {
      const active = list.current?.querySelector<HTMLElement>('[data-testid="voice-library-take"][aria-pressed="true"]');
      active?.focus({ preventScroll: true });
      active?.scrollIntoView({ block: "nearest" });
      focusRow.current = false;
    }
    if (canLoad && index >= choices.length - 5 && !failed) more();
  }, [choice?.id, index, canLoad, choices.length, failed]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!list.current) return;
    if (view === "saved") list.current.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    else list.current.scrollTop = 0;
  }, [view, jobId, JSON.stringify(criteria), view === "saved" ? picked : null]);
  const edit = async (change: Edit) => {
    if (!entry || busy || role.archived) return false;
    setBusy(true);
    const following = index < 0 ? choices[0] : choices[index + 1] ?? choices[index - 1];
    try {
      const updated = await call("voiceLibrary.edit", { ...ref, version: entry.version, ...change });
      setEntry((old) => !old || updated.version >= old.version ? updated : old);
      const last = drags.picks[cell]?.recording;
      if (change.op === "adopt" || change.op === "add" || change.op === "assemble") {
        const added = updated.takes.at(-1)!;
        remember({ id: added.id, take: added });
      } else if (change.op === "revise" || change.op === "remove") {
        const revised = updated.takes.find((r) => r.id === change.takeId);
        if (revised) remember({ id: revised.id, take: revised });
        else if (last?.takeId === change.takeId) drags.remember(cell, null);
      } else if (change.op === "restore" && !updated.excluded.length) changeTab("candidates");
      if (change.op === "adopt" || change.op === "exclude") {
        setTab("candidates");
        if (following) navigate(following, autoListen, true, false);
        else if (change.op === "adopt") {
          changeTab("saved");
          select(updated.takes.at(-1)!.id);
        }
      } else if (change.op === "add" || change.op === "assemble") {
        changeTab("saved");
        select(updated.takes.at(-1)!.id);
      }
      refresh();
      return true;
    } catch (error) {
      report(error);
      reload();
      return false;
    } finally {
      setBusy(false);
    }
  };
  const disabled = busy || role.archived;
  if (!entry) return <section className={s.panel}><h3>{label(cell)}</h3></section>;
  function keyboard(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || !choice || editor ||
      !(e.target as HTMLElement).closest('[data-testid="voice-library-take"]')) return;
    const delta = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    const key = e.key.toLowerCase();
    if (!delta && key !== " " && !(candidate && (key === "s" || key === "x"))) return;
    e.preventDefault();
    e.stopPropagation();
    if (busy || (!delta && e.repeat)) return;
    if (delta) {
      const row = choices[index < 0 ? 0 : index + delta];
      if (row) navigate(row, autoListen, true);
      else if (canLoad && delta > 0) more();
    } else if (key === " ") {
      if (raw) {
        remember(choice);
        wave.current?.play(e.shiftKey ? "context" : "cut");
      } else navigate(choice, true);
    } else if (key === "s") wave.current?.save();
    else if (candidate) void edit({ op: "exclude", candidate });
  }
  const pending = !!entry.pending;
  const remove = candidate
    ? <Button size="sm" isDisabled={disabled} onPress={() => void edit({ op: "exclude", candidate })}>{t("voices.exclude")}</Button>
    : take && <Button size="sm" variant="flat" isDisabled={disabled} onPress={() => void edit({ op: "remove", takeId: take.id })}>{t("voices.remove")}</Button>;
  const details = raw && <div className={s.summary}>
    <span className="num">#{choice?.id.slice(0, 6)} · {raw.sourceStart.toFixed(3)}s</span>
    {raw.speaker && <span data-user-data>{raw.speaker}</span>}
    {take?.actor === "agent" && <span>{t("voices.agent")}</span>}
    <span>{t(`voices.evidence.${raw.evidence}`)}</span>
    {raw.transition && <span>{t("voices.transitionPitch", {
      previous: raw.transition.previousMidi == null ? t("voices.unknownPitch") : notes(raw.transition.previousMidi),
      target: raw.transition.targetMidi == null ? t("voices.unknownPitch") : notes(raw.transition.targetMidi),
    })}{raw.transition.deltaSemitones == null ? "" : ` · ${t("voices.pitchDelta", { n: raw.transition.deltaSemitones.toFixed(1) })}`}</span>}
    {raw.transition?.consonantStart != null && <span>{t("voices.consonantEstimate", { ms: Math.round((raw.transition.consonantStart - raw.start) * 1000) })}</span>}
    {raw.transition && <span>{t("voices.candidateFilter.tailEvidence", { ms: measured(raw.transition.previousTailMs) })}</span>}
    {raw.transition && raw.transition.kind !== "vv" && <>
      <span>{t("voices.candidateFilter.alignedConsonant", { ms: measured(raw.transition.alignedConsonantMs) })}</span>
      <span>{t("voices.candidateFilter.activeConsonant", { ms: measured(raw.transition.consonantMs) })}</span>
      <span>{t("voices.candidateFilter.leadingQuiet", { ms: measured(raw.transition.leadingQuietMs) })}</span>
    </>}
    {raw.issues?.map((issue) => <span key={issue} className={s.issue}>{t(`voices.transitionIssue.${issue}`)}</span>)}
  </div>;
  const total = result?.count ?? suggestions;
  const back = (to: Tab) => <Button size="sm" variant="flat" icon={<ArrowLeft />} data-testid="voice-back"
    onPress={() => changeTab(to)}>{t(to === "saved" ? "voices.retained" : "voices.candidates")}</Button>;
  return <section className={s.cell}>
    <div className={s.cellTitle}>
      <div className={s.actions}>
        <h2 data-testid="voice-library-current" data-user-data>{label(cell)}</h2>
        {cell !== label(cell) && <span className="mono" data-user-data>{cell.replace(/[.>]/gu, " ")}</span>}
      </div>
      {legend}
      <div className={s.actions}>
        {!retired && cell.includes(">") && <Button size="sm" onPress={() => void edit({ op: "list", listed: !entry.listed })} isDisabled={disabled}>
          {t(entry.listed ? "voices.unlist" : "voices.watch")}
        </Button>}
        <Button size="sm" icon={<Plus />} data-testid="voice-library-manual" isDisabled={disabled} onPress={() => setEditor(editor === "manual" ? null : "manual")}>{t("voices.manual")}</Button>
        <Button size="sm" icon={<Layers2 />} data-testid="voice-library-compose" isDisabled={disabled}
          onPress={() => setEditor(editor === "assembly" ? null : "assembly")}>{t("voices.compose")}</Button>
        <Button size="sm" variant="flat" icon={<Undo2 />} data-testid="voice-undo" isDisabled={disabled || !entry.version}
          onPress={() => {
            void call("voiceLibrary.undo", { ...ref, version: entry.version }).then(() => { reload(); refresh(); }, report);
          }}>{t("voices.undo")}</Button>
        {editor && <Button size="sm" onPress={() => setEditor(null)}>{t("common.close")}</Button>}
      </div>
    </div>
    {cell === "cl" && <Callout>{t("voices.clTiming")}</Callout>}
    {role.archived && <Callout>{t("voices.archived")}</Callout>}
    <SplitPane ratio={listRatio} onRatio={resizeList} min={0.27} max={0.48} label={t("voices.resizeList")} testId="voice-list-split"
      left={<div className={s.candidates} data-testid="voice-library-candidates">
        <div className={s.listHead}>
          {view === "saved" ? <>
            <strong>{t("voices.retained")} {entry.takes.length}</strong>
            <Button size="sm" icon={<Search />} onPress={() => changeTab("candidates")} data-testid="voice-find-more">
              {t("voices.findMore")}{total != null && ` · ${total}`}
            </Button>
          </> : view === "excluded" ? <>
            {back("candidates")}<strong>{t("voices.dismissed")} {entry.excluded.length}</strong>
          </> : <>
            {back("saved")}
            <strong>{t("voices.candidates")} {result?.count}</strong>
            {!!entry.excluded.length && <Button size="sm" variant="flat" data-testid="voice-excluded"
              onPress={() => changeTab("excluded")}>{t("voices.dismissed")} {entry.excluded.length}</Button>}
          </>}
        </div>
        {view === "candidates" && <>
          <CellSearch role={role} cell={cell} job={job} pending={pending} value={criteria}
            settings={settings} change={changeFilters} onSearch={() => { setTab("candidates"); reload(); }} />
          {pending && <div className={s.actions}>
            <small>{t("voices.searching")}</small>
            <Button variant="flat" size="sm" onPress={() => useApp.getState().setTasksOpen(true)}>{t("tasks.title")}</Button>
          </div>}
          {result?.needsRescan && jobId && <div className={s.actions}>
            <small>{t("voices.candidateFilter.legacy")}</small>
            <Button size="sm" isDisabled={disabled || !!rescanJob || pending} onPress={() => {
              setRescanJob(jobId);
              void call("voiceLibrary.search", { roleId: role.id, fromJobId: jobId, keys: [cell] }).then((started) => {
                setRescanJob(started.finished_at ? null : started.id);
                reload();
              }, (error) => { setRescanJob(null); report(error); });
            }}>{t("voices.candidateFilter.rescan")}</Button>
          </div>}
          {result && !result.count && <small>{t(result.filtered ? "voices.filtered" : result.coverage.unavailable && result.coverage.unavailable === result.coverage.included ? "voices.noUsable" : "voices.noMatch")}</small>}
          {!job && !pending && <small>{t("voices.noSearch")}</small>}
        </>}
        {view !== "excluded" && <div className={s.actions}>
          <Switch label={t("voices.autoListen")} isSelected={autoListen} onChange={setAutoListen} />
          <small>{t("voices.autoListen")}</small>
          {index >= 0 && <small className="num">{index + 1} / {view === "saved" ? choices.length : result?.count}</small>}
        </div>}
        <div className={s.rows} ref={list} onKeyDownCapture={keyboard} onScroll={({ currentTarget: el }) => {
          if (canLoad && el.scrollHeight - el.scrollTop - el.clientHeight < 320) more();
        }}>
          {choices.map((c) => {
            const kept = "take" in c ? c.take : null;
            const r = "raw" in c ? c.raw : c.take.raw;
            const active = choice?.id === c.id;
            const prepare = kept?.stale ? undefined : drags.prepare(recording(c));
            const run = r?.voicedRun;
            const detail = [
              r && (r.midi == null ? t("voices.unknownPitch") : notes(r.midi)),
              r && candidateDuration(r),
              run ? t("voices.voicedLength", { ms: Math.round((run.end - run.start) * 1000) })
                : r?.voicedRun === null && t("voices.noRun"),
              kept?.kind === "assembled" && kept.parts.map((part) => label(part.key)).join(" + "),
              !kept && result?.newlyVisible?.includes(c.id) && t("voices.candidateFilter.new"),
            ].filter(Boolean).join(" · ");
            return <div key={c.id} className={s.choice}>
              <DragSurface className={s.rowBody} prepare={prepare} alt><span onDoubleClick={() => navigate(c, true)}>
                <Button variant={active ? "primary" : "flat"} size="sm" aria-pressed={active} data-testid="voice-library-take"
                  excludeFromTabOrder={!active && index >= 0}
                  onPress={() => navigate(c, autoListen && !active)}>
                  <span className={s.takeDetail} title={detail}>
                    {(kept?.stale || !!r?.issues?.length) && <b className={s.issue}>{t("voices.pending")} · </b>}
                    {detail}
                  </span>
                  <span className={s.takeName} data-user-data>{r?.name ?? t("voices.assembled")}</span>
                </Button>
              </span></DragSurface>
              <AudioButton freeze={prepare} file={(drag) => prepare!()(drag)} isDisabled={!prepare}
                title={t("voices.dragRow")} aria-label={t("voices.listen")} onPress={() => navigate(c, true)} data-testid="voice-row-drag" />
            </div>;
          })}
          {view === "candidates" && failed && <Button size="sm" onPress={more}>{t("voices.moreRows")}</Button>}
          {view === "saved" && !choices.length && <small>{t(entry.takes.length ? "voices.noMatch" : "voices.emptyRetained")}</small>}
          {view === "excluded" && entry.excluded.map((item) => <div key={item.id} className={s.actions}>
            <small data-user-data>{item.name} · {item.sourceStart.toFixed(3)}s</small>
            <Button size="sm" isDisabled={disabled} onPress={() => void edit({ op: "restore", excludedId: item.id })}>{t("voices.restoreTake")}</Button>
          </div>)}
        </div>
        {view === "candidates" && result && <AnchoredPanel title={t("voices.coverage")} placement="top start"
          trigger={<Button size="sm" variant="flat">{t("voices.coverage")}</Button>}>
          <div className={s.summary}>
            <span>{t("voices.searched")} <b>{result.coverage.included}</b></span>
            {result.coverage.fallback > 0 && <span>{t("voices.fallback")} <b>{result.coverage.fallback}</b></span>}
            {result.coverage.unavailable > 0 && <span>{t("voices.noAnalysis")} <b>{result.coverage.unavailable}</b></span>}
            {result.coverage.changed > 0 && <span>{t("voices.changed")} <b>{result.coverage.changed}</b></span>}
            {result.retainedMatching != null && !!entry.takes.length &&
              <span>{t("voices.candidateFilter.retained", { matching: result.retainedMatching, total: entry.takes.filter((r) => r.raw).length })}</span>}
          </div>
        </AnchoredPanel>}
      </div>}
      right={<div className={s.inspector} data-form={!!editor || take?.kind === "assembled"}>
        {!editor && choice && <small className={s.keys}>{t(candidate ? "voices.reviewKeys" : raw ? "voices.savedKeys" : "voices.assemblyKeys")}</small>}
        {pinned && pinned.id === choice?.id && result?.outsideFilter && <Callout tone="warn">{t("voices.candidateFilter.outside")}</Callout>}
        {editor === "manual" ? <ManualRecording key={draftPage} roleId={role.id} cell={cell} page={draftPage} scope={role.scope ?? {}} disabled={disabled} edit={edit} />
          : editor === "assembly" || take?.kind === "assembled" ? <AssemblyEditor key={`${draftPage}.${editor === "assembly" ? "new" : `${take?.id}:${take?.revision}`}`}
            roleId={role.id} cell={cell} page={draftPage} take={editor === "assembly" ? null : take} disabled={disabled} edit={edit} />
          : raw ? <RecordingWave controls={wave} details={details} secondary={remove}
            preview={preview && preview.id === choice?.id ? preview : undefined}
            key={`${choice?.id}:${take?.revision ?? 0}`} raw={raw} request={{ ...ref, ...(take ? { takeId: take.id, revision: take.revision } : { candidate }) }}
            draftKey={`${draftPage}.recording.${raw.id}`} revision={String(take?.revision ?? raw.runId)} stale={take?.stale} disabled={disabled || (take?.stale ?? false)}
            action={t(take ? "voices.saveRecording" : "voices.retain")}
            save={(marks) => edit(take ? { op: "revise", takeId: take.id, marks } : { op: "adopt", candidate, marks })} />
          : <EmptyState size="inline" title={t("voices.selectTake")} />}
        {!editor && take?.kind === "assembled" && <div className={s.actions}>{remove}</div>}
        {!editor && take?.stale && <Callout tone="warn">{t("voices.stale")}</Callout>}
      </div>} />
  </section>;
}

function measured(ms: number | null | undefined) {
  return ms == null ? t("voices.candidateFilter.unmeasured") : t("voices.duration", { ms: Math.round(ms) });
}

function candidateDuration(raw: VoiceLibraryRaw) {
  return raw.transition?.kind === "vc" ? t("voices.candidateFilter.activeConsonant", { ms: measured(raw.transition.consonantMs) })
    : t("voices.duration", { ms: Math.round(raw.effectiveMs) });
}
