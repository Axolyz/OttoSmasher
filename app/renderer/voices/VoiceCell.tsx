import { ChevronLeft, ChevronRight, Layers2, Play, Plus, Search, Undo2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { call, useCoreEvent, useGeneration } from "../api/core";
import type {
  JobSummary, VoiceLibraryEdit, VoiceLibraryEntry, VoiceLibraryFilter, VoiceLibraryJob, VoiceLibraryOptions, VoiceLibraryRaw, VoiceLibraryResults,
  VoiceLibraryRole, VoiceLibraryScope, VoiceLibraryTake,
} from "../api/types";
import { Button } from "../components/Button";
import { Callout, Disclosure, EmptyState, Segmented } from "../components/Controls";
import { OptionalNumber, TextField } from "../components/Fields";
import { t } from "../i18n";
import { useApp } from "../state/store";
import { CellCandidateFilters, type CandidateSettings } from "./CandidateFilters";
import { VoiceHandoff } from "./VoiceHandoff";
import { AssemblyEditor, ManualRecording } from "./VoiceEditors";
import { ScopeFields } from "./ScopeFields";
import { playVoice, RecordingWave } from "./VoiceRecordingWave";
import { label, notes, report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

const PAGE_SIZE = 5;

type Filter = "all" | "raw" | "assembled";
type Choice = { id: string; take: VoiceLibraryTake } | { id: string; raw: VoiceLibraryRaw; jobId: string };
type Edit = Omit<VoiceLibraryEdit, "roleId" | "key" | "version">;
type JobView = "local" | "presearch";

export function VoiceCell({ role, cell, refresh, settings, changeFilters }: {
  role: VoiceLibraryRole; cell: string; refresh: () => void;
  settings: CandidateSettings; changeFilters: (value: CandidateSettings) => void;
}) {
  const [entry, setEntry] = useState<VoiceLibraryEntry | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [jobView, setJobView] = useState<JobView | null>(null);
  const [snapshot, setSnapshot] = useState<{
    jobId: string; view: JobView; result: VoiceLibraryResults; criteria: VoiceLibraryFilter; previousFilter?: VoiceLibraryFilter;
  } | null>(null);
  const [page, setPage] = useState(0);
  const [editor, setEditor] = useState<"manual" | "assembly" | null>(null);
  const [busy, setBusy] = useState(false);
  const [rescanJob, setRescanJob] = useState<string | null>(null);
  const displayed = useRef<string | undefined>(undefined);
  const criteria = useMemo(() => ({ ...settings.filter, ...settings.cellFilters?.[cell] }), [settings, cell]);
  const next = useGeneration();
  const savedSelection = useRef(false);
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
    let current = true;
    void call("ui.get", { page: draftPage }).then((saved) => {
      if (current && !savedSelection.current && typeof saved.selection === "string") setSelection(saved.selection);
    }, report);
    return () => { current = false; };
  }, [role.id, cell]); // eslint-disable-line react-hooks/exhaustive-deps
  const select = (id: string) => {
    savedSelection.current = true;
    setSelection(id);
    setEditor(null);
    void call("ui.set", { page: draftPage, key: "selection", value: id }).catch(report);
  };
  useCoreEvent("voiceLibrary.changed", (data) => {
    const e = data as { id: string; key?: string };
    if (e.id === role.id && (!e.key || e.key === cell)) reload();
  });
  useCoreEvent("job.updated", (data) => {
    const job = data as JobSummary;
    if (job.finished_at && job.id === rescanJob) setRescanJob(null);
    if (job.kind === "voiceLibrary.search" && job.affects.voiceLibrary?.includes(role.id) && job.finished_at) reload();
  });
  const shown = jobView ?? (entry?.local ? "local" : "presearch");
  const job = entry?.[shown];
  const pending = job?.status === "running" || job?.status === "queued";
  const jobId = (job?.status === "succeeded" ? job.id : pending && snapshot?.view === shown ? snapshot.jobId : null);
  const result = snapshot?.jobId === jobId ? snapshot.result : null;
  useEffect(() => { setPage(0); }, [jobId, entry?.version, criteria]);
  useEffect(() => {
    if (!jobId) return;
    let current = true;
    const timer = setTimeout(() => {
      const selected = displayed.current ?? selection;
      const previousFilter = snapshot?.jobId === jobId
        ? snapshot.criteria !== criteria ? snapshot.criteria : snapshot.previousFilter : undefined;
      void call("voiceLibrary.results", {
        ...ref, jobId, filter: criteria, offset: page * PAGE_SIZE, limit: PAGE_SIZE, ...(previousFilter ? { previousFilter } : {}),
        ...(selected ? { selected } : {}),
      }).then((value) => {
        if (!current) return;
        setSnapshot({ jobId, view: shown, result: value, criteria, previousFilter });
      }, report);
    }, 90);
    return () => { current = false; clearTimeout(timer); };
  }, [jobId, entry?.version, criteria, page]); // eslint-disable-line react-hooks/exhaustive-deps
  const edit = async (change: Edit) => {
    if (!entry || busy || role.archived) return false;
    setBusy(true);
    try {
      const updated = await call("voiceLibrary.edit", { ...ref, version: entry.version, ...change });
      setEntry((old) => !old || updated.version >= old.version ? updated : old);
      if (change.op === "adopt" || change.op === "add" || change.op === "assemble") {
        const last = updated.takes.at(-1);
        if (last) select(last.id);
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

  const savedChoices: Choice[] = entry.takes.filter((take) => filter === "all" || filter === take.kind).map((take) => ({ id: take.id, take }));
  const matches: Choice[] = jobId && filter !== "assembled"
    ? (result?.items ?? []).map((raw) => ({ id: raw.id, raw, jobId })) : [];
  const choices = [...savedChoices, ...matches];
  const selected = selection ?? displayed.current;
  const pinned: Choice | undefined = jobId && result?.selected && (result.selected.id === selected || result.selected.id === displayed.current)
    && !entry.excluded.some((x) => x.id === result.selected?.id) && filter !== "assembled"
    ? { raw: result.selected, id: result.selected.id, jobId } : undefined;
  const choice = choices.find((c) => c.id === selected) ?? pinned ?? choices[0];
  displayed.current = choice?.id;
  const take = choice && "take" in choice ? choice.take : null;
  const raw = choice ? "raw" in choice ? choice.raw : choice.take.raw : null;
  const candidate = choice && "jobId" in choice ? { jobId: choice.jobId, candidateId: choice.raw.id } : undefined;
  function keyboard(e: KeyboardEvent) {
    if ((e.target as HTMLElement).closest("input,textarea,[role=radiogroup]")) return;
    const delta = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (!delta || !choices.length) return;
    e.preventDefault();
    const i = Math.max(0, choices.findIndex((c) => c.id === choice?.id));
    const next = choices[(i + delta + choices.length) % choices.length];
    if (next) select(next.id);
  }
  const button = (id: string, text: string, detail: string, active: boolean, audition: () => void) =>
    <div className={s.choice} key={id}>
      <Button variant={active ? "primary" : "flat"} size="sm" aria-pressed={active} data-testid="voice-library-take" onPress={() => select(id)}>
        <span className={s.takeName} data-user-data>{text}</span><span className={s.takeDetail}>{detail}</span>
      </Button>
      <Button size="sm" variant="flat" icon={<Play />} aria-label={t("voices.listen")} onPress={audition} />
    </div>;
  return <section className={s.cell}>
    <div className={s.cellTitle}>
      <h2 data-testid="voice-library-current" data-user-data>{label(cell)}</h2>
      <div className={s.actions}>
        {cell.includes(">") && <Button size="sm" onPress={() => void edit({ op: "list", listed: !entry.listed })} isDisabled={disabled}>
          {t(entry.listed ? "voices.unlist" : "voices.watch")}
        </Button>}
        <Button size="sm" icon={<Plus />} data-testid="voice-library-manual" isDisabled={disabled} onPress={() => setEditor(editor === "manual" ? null : "manual")}>{t("voices.manual")}</Button>
        <Button size="sm" icon={<Layers2 />} data-testid="voice-library-compose" isDisabled={disabled} onPress={() => setEditor(editor === "assembly" ? null : "assembly")}>{t("voices.compose")}</Button>
        <Button size="sm" variant="flat" icon={<Undo2 />} isDisabled={disabled || !entry.version} onPress={() => {
          void call("voiceLibrary.undo", { ...ref, version: entry.version }).then(() => { reload(); refresh(); }, report);
        }}>{t("voices.undo")}</Button>
      </div>
    </div>
    {cell === "cl" && <Callout>{t("voices.clTiming")}</Callout>}
    {role.archived && <Callout>{t("voices.archived")}</Callout>}
    {!!entry.takes.length && <VoiceHandoff key={entry.version} roleId={role.id} entry={entry} />}
    <CellSearch role={role} cell={cell} local={entry.local}
      onSearch={() => { setJobView("local"); reload(); }} />
    <CellCandidateFilters cell={cell} settings={settings} change={changeFilters} />
    <div className={s.review}>
      <div className={s.candidates} data-testid="voice-library-candidates" onKeyDown={keyboard} aria-label={t("voices.candidates")}>
        <Segmented<Filter> value={filter} onChange={setFilter} label={t("voices.candidates")} wrap options={[
          { id: "all", label: t("voices.all") }, { id: "raw", label: t("voices.raw") }, { id: "assembled", label: t("voices.assembled") },
        ]} />
        <section>
          <h3>{t("voices.retained")}</h3>
          {!savedChoices.length && <small>{t("voices.emptyRetained")}</small>}
          {savedChoices.length > 0 && result?.retainedMatching != null && Object.keys(criteria).length > 0 &&
            <small>{t("voices.candidateFilter.retained", { matching: result.retainedMatching, total: entry.takes.filter((take) => take.raw).length })}</small>}
          {savedChoices.map((c) => {
            if (!("take" in c)) return null;
            const row = c.take;
            const pitch = row.raw?.midi == null ? "" : notes(row.raw.midi);
            const detail = [t(`voices.${row.kind}`), pitch, row.stale ? t("voices.stale") : "", row.actor === "agent" ? t("voices.agent") : "", row.raw?.speaker ?? ""].filter(Boolean).join(" · ");
            return button(c.id, row.raw?.name ?? t("voices.assembled"), detail, choice?.id === c.id,
              () => void playVoice({ ...ref, takeId: row.id }, row.raw?.id ?? row.id, row.raw?.name ?? label(cell)));
          })}
        </section>
        {filter !== "assembled" && <section>
          <h3>{t("voices.suggestions")}</h3>
          <Segmented<JobView> value={shown} onChange={(value) => { setJobView(value); }} label={t("voices.resultsView")} options={[
            { id: "local", label: t("voices.local"), isDisabled: !entry.local }, { id: "presearch", label: t("voices.presearch"), isDisabled: !entry.presearch },
          ]} />
          {job && (job.status === "queued" || job.status === "running") && <div className={s.actions}>
            <small>{t("voices.searching")}</small>
            <Button variant="flat" size="sm" onPress={() => useApp.getState().setTasksOpen(true)}>{t("tasks.title")}</Button>
          </div>}
          {result && <div className={s.summary}>
            <span>{t("voices.searched")} <b>{result.coverage.included}</b></span>
            {result.coverage.fallback > 0 && <span>{t("voices.fallback")} <b>{result.coverage.fallback}</b></span>}
            {result.coverage.unavailable > 0 && <span>{t("voices.noAnalysis")} <b>{result.coverage.unavailable}</b></span>}
            {result.coverage.changed > 0 && <span>{t("voices.changed")} <b>{result.coverage.changed}</b></span>}
          </div>}
          {result?.needsRescan && jobId && <div className={s.actions}>
            <small>{t("voices.candidateFilter.legacy")}</small>
            <Button size="sm" isDisabled={disabled || !!rescanJob || pending} onPress={() => {
              setRescanJob(jobId);
              void call("voiceLibrary.search", { roleId: role.id, fromJobId: jobId }).then((started) => {
                setRescanJob(started.finished_at ? null : started.id);
                setJobView(shown);
                reload();
              }, (error) => { setRescanJob(null); report(error); });
            }}>{t("voices.candidateFilter.rescan")}</Button>
          </div>}
          {result && !result.count && <small>{t(result.filtered ? "voices.filtered" : result.coverage.unavailable && result.coverage.unavailable === result.coverage.included ? "voices.noUsable" : "voices.noMatch")}</small>}
          {!job && <small>{t("voices.noSearch")}</small>}
          {result?.items.map((row) => {
            const newlyVisible = result.newlyVisible?.includes(row.id);
            const detail = [row.midi == null ? t("voices.unknownPitch") : notes(row.midi), candidateDuration(row), row.speaker,
              row.issues?.length ? t("voices.pending") : "", newlyVisible ? t("voices.candidateFilter.new") : ""].filter(Boolean).join(" · ");
            return button(row.id, row.name, detail, choice?.id === row.id,
              () => jobId && void playVoice({ ...ref, candidate: { jobId, candidateId: row.id } }, row.id, row.name));
          })}
          {result && result.count > PAGE_SIZE && <div className={s.actions}>
            <Button variant="flat" size="sm" aria-label={t("voices.prev")} icon={<ChevronLeft />} isDisabled={page === 0} onPress={() => setPage(page - 1)} />
            <small className="num">{page + 1} / {Math.ceil(result.count / PAGE_SIZE)}</small>
            <Button variant="flat" size="sm" aria-label={t("voices.nextPage")} icon={<ChevronRight />} isDisabled={(page + 1) * PAGE_SIZE >= result.count} onPress={() => setPage(page + 1)} />
          </div>}
          {entry.excluded.length > 0 && <Disclosure title={t("voices.excluded", { n: entry.excluded.length })}>
            {entry.excluded.map((item) => <div key={item.id} className={s.actions}>
              <small data-user-data>{item.name} · {item.sourceStart.toFixed(3)}s</small>
              <Button size="sm" isDisabled={disabled} onPress={() => void edit({ op: "restore", excludedId: item.id })}>{t("voices.restoreTake")}</Button>
            </div>)}
          </Disclosure>}
        </section>}
      </div>
      <div className={s.inspector}>
        {pinned?.id === choice?.id && result?.outsideFilter && <Callout tone="warn">{t("voices.candidateFilter.outside")}</Callout>}
        {editor === "manual" ? <ManualRecording key={draftPage} roleId={role.id} cell={cell} page={draftPage} scope={role.scope ?? {}} disabled={disabled} edit={edit} />
          : editor === "assembly" || take?.kind === "assembled" ? <AssemblyEditor key={`${draftPage}.${editor === "assembly" ? "new" : `${take?.id}:${take?.revision}`}`}
            roleId={role.id} cell={cell} page={draftPage} take={editor === "assembly" ? null : take} disabled={disabled} edit={edit} />
          : raw ? <RecordingWave key={`${choice?.id}:${take?.revision ?? 0}`} raw={raw} request={{ ...ref, ...(take ? { takeId: take.id } : { candidate }) }}
            draftKey={`${draftPage}.recording.${raw.id}`} revision={String(take?.revision ?? raw.runId)} disabled={disabled || (take?.stale ?? false)}
            action={t(take ? "voices.saveRecording" : "voices.retain")}
            save={(marks) => edit(take ? { op: "revise", takeId: take.id, marks } : { op: "adopt", candidate, marks })} />
          : <EmptyState size="inline" title={t("voices.selectTake")} />}
        {!editor && <div className={s.actions}>
          {candidate && <Button size="sm" isDisabled={disabled} onPress={() => void edit({ op: "exclude", candidate })}>{t("voices.exclude")}</Button>}
          {take && <Button size="sm" variant="flat" isDisabled={disabled} onPress={() => void edit({ op: "remove", takeId: take.id })}>{t("voices.remove")}</Button>}
          {take?.stale && <Callout tone="warn">{t("voices.stale")}</Callout>}
        </div>}
        {!editor && raw && <div className={s.summary}>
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
        </div>}
      </div>
    </div>
  </section>;
}

function measured(ms: number | null | undefined) {
  return ms == null ? t("voices.candidateFilter.unmeasured") : t("voices.duration", { ms: Math.round(ms) });
}

function candidateDuration(raw: VoiceLibraryRaw) {
  return raw.transition?.kind === "vc" ? t("voices.candidateFilter.activeConsonant", { ms: measured(raw.transition.consonantMs) })
    : t("voices.duration", { ms: Math.round(raw.effectiveMs) });
}

function CellSearch({ role, cell, local, onSearch }: {
  role: VoiceLibraryRole; cell: string; local: VoiceLibraryJob | null; onSearch: () => void;
}) {
  const [options, setOptions] = useState<VoiceLibraryOptions | null>(null);
  const [scope, setScope] = useState<VoiceLibraryScope | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const current = options ?? { ...local?.options };
  const scopeValue = scope ?? local?.scope ?? role.scope ?? {};
  const number = (key: "minMs" | "minConsonantMs" | "minMidi" | "maxMidi" | "targetMidi", def: number | null, max: number) =>
    <label key={key}>{t(`voices.settings.${key}`)}<OptionalNumber value={current[key] ?? def} min={0} max={max}
      label={t(`voices.settings.${key}`)} onChange={(v) => {
        const next = { ...current };
        if (v == null) delete next[key];
        else next[key] = v;
        setOptions(next);
      }} /></label>;
  const submit = () => {
    setSubmitting(true);
    void call("voiceLibrary.search", { roleId: role.id, keys: [cell], options: current, scope: scopeValue }).then(onSearch, report).finally(() => setSubmitting(false));
  };
  return <div className={s.search}>
    <Button size="sm" icon={<Search />} variant="primary" isDisabled={role.archived || submitting} onPress={submit} data-testid="voice-library-search">{t("voices.searchCell")}</Button>
    <Disclosure title={t("voices.searchSettings")}>
      <div className={s.fields}>
        {number("minMs", 80, 5000)}{number("minConsonantMs", 15, 5000)}
        {number("minMidi", null, 127)}{number("maxMidi", null, 127)}{number("targetMidi", null, 127)}
        <label>{t("voices.previous")}<TextField label={t("voices.previous")} value={current.previous ?? ""} onChange={(previous) => setOptions({ ...current, previous })} /></label>
        <label>{t("voices.following")}<TextField label={t("voices.following")} value={current.next ?? ""} onChange={(next) => setOptions({ ...current, next })} /></label>
      </div>
      <Segmented<"duration" | "stable"> value={current.ranking ?? "duration"} label={t("voices.ranking")} onChange={(ranking) => setOptions({ ...current, ranking })} options={[
        { id: "duration", label: t("voices.durationFirst") }, { id: "stable", label: t("voices.stableFirst") },
      ]} />
      <ScopeFields scope={scopeValue} change={setScope} />
      <Button size="sm" variant="flat" onPress={() => { setScope(role.scope ?? {}); setOptions({}); }}>{t("voices.defaults")}</Button>
    </Disclosure>
  </div>;
}
