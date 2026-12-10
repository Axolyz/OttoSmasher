import { ChevronLeft, ChevronRight, Layers2, Play, Plus, Search, Undo2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { call, useCoreEvent, useGeneration } from "../api/core";
import type {
  JobSummary, VoiceLibraryEdit, VoiceLibraryEntry, VoiceLibraryFilter, VoiceLibraryJob, VoiceLibraryOptions, VoiceLibraryRaw, VoiceLibraryResults,
  VoiceLibraryRole, VoiceLibraryScope, VoiceLibraryTake,
} from "../api/types";
import { Button } from "../components/Button";
import { Callout, Disclosure, EmptyState, Segmented } from "../components/Controls";
import { OptionalNumber, Select, TextField } from "../components/Fields";
import { t } from "../i18n";
import { useApp } from "../state/store";
import { CellCandidateFilters, type CandidateSettings } from "./CandidateFilters";
import { AssemblyEditor, ManualRecording } from "./VoiceEditors";
import type { ReviewJump } from "./PresearchRecommendations";
import { ScopeFields } from "./ScopeFields";
import { playVoice, RecordingWave } from "./VoiceRecordingWave";
import { label, notes, report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

type Filter = "all" | "raw" | "assembled";
type Choice = { id: string; take: VoiceLibraryTake } | { id: string; raw: VoiceLibraryRaw; jobId: string };
type Edit = Omit<VoiceLibraryEdit, "roleId" | "key" | "version">;
type JobView = "local" | "presearch";

export function VoiceCell({ role, cell, color, refresh, jump, settings, changeFilters }: {
  role: VoiceLibraryRole; cell: string; color: string; refresh: () => void; jump: ReviewJump | null;
  settings: CandidateSettings; changeFilters: (value: CandidateSettings) => void;
}) {
  const [entry, setEntry] = useState<VoiceLibraryEntry | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [jobView, setJobView] = useState<JobView | null>(null);
  const [snapshot, setSnapshot] = useState<{
    jobId: string; view: JobView; result: VoiceLibraryResults; criteria: VoiceLibraryFilter; previousFilter?: VoiceLibraryFilter;
  } | null>(null);
  const [page, setPage] = useState<{ group: string; index: number } | null>(null);
  const [pages, setPages] = useState<Record<string, { index: number; items: VoiceLibraryRaw[]; newlyVisible?: string[] }>>({});
  const [editor, setEditor] = useState<"manual" | "assembly" | null>(null);
  const [busy, setBusy] = useState(false);
  const [rescanJob, setRescanJob] = useState<string | null>(null);
  const [songFilter, setSongFilter] = useState<VoiceLibraryFilter | undefined>(jump?.filter);
  const displayed = useRef<string | undefined>(undefined);
  const criteria = useMemo(() => ({ ...settings.filter, ...settings.cellFilters?.[cell], ...songFilter }), [settings, cell, songFilter]);
  const next = useGeneration();
  const savedSelection = useRef(Boolean(jump?.candidate));
  const [focus, setFocus] = useState(jump?.candidate);
  const [searchPreset, setSearchPreset] = useState(0);
  const ref = { roleId: role.id, key: cell, color };
  const draftPage = color === "main" ? `voiceLibrary.${role.id}.${cell}` : `voiceLibrary.${role.id}.${color}.${cell}`;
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
  useEffect(() => {
    setFocus(jump?.candidate);
    setSongFilter(jump?.filter);
    if (jump?.candidate) {
      setFilter("all");
      select(jump.candidate.candidateId);
    }
    if (jump?.range) setSearchPreset((preset) => preset + 1);
  }, [jump]); // eslint-disable-line react-hooks/exhaustive-deps
  useCoreEvent("voiceLibrary.changed", (data) => {
    const e = data as { id: string; key?: string };
    if (e.id === role.id && (!e.key || e.key === cell)) reload();
  });
  useCoreEvent("job.updated", (data) => {
    const job = data as JobSummary;
    if (job.finished_at && job.id === rescanJob) setRescanJob(null);
    if (job.kind === "voiceLibrary.search" && job.affects.voiceLibrary?.includes(role.id) && job.finished_at) reload();
  });
  const shown = focus ? entry?.local?.id === focus.jobId ? "local" : "presearch"
    : jobView ?? (entry?.local ? "local" : "presearch");
  const job = entry?.[shown];
  const pending = job?.status === "running" || job?.status === "queued";
  const jobId = focus?.jobId ?? (job?.status === "succeeded" ? job.id : pending && snapshot?.view === shown ? snapshot.jobId : null);
  const result = snapshot?.jobId === jobId ? snapshot.result : null;
  const bandMode = cell.includes(">") ? "transitions" : "pronunciations";
  const appliedCuts = shown === "presearch" ? role.presearchBands?.find((b) => b.color === color && b.mode === bandMode)?.cuts.join() : undefined;
  const focusId = focus?.candidateId;
  useEffect(() => {
    let current = true;
    if (!jobId) { setPage(null); setPages({}); }
    const timer = setTimeout(() => {
      const selected = focusId === selection ? focusId : displayed.current ?? selection;
      const previousFilter = snapshot?.jobId === jobId
        ? snapshot.criteria !== criteria ? snapshot.criteria : snapshot.previousFilter : undefined;
      if (jobId) void call("voiceLibrary.results", {
        ...ref, jobId, filter: criteria, ...(previousFilter ? { previousFilter } : {}),
        ...(focusId ? { focus: focusId } : {}), ...(selected ? { selected } : {}),
      }).then((value) => {
        if (!current) return;
        setSnapshot({ jobId, view: shown, result: value, criteria, previousFilter });
        setPage(null);
        setPages({});
      }, report);
    }, 90);
    return () => { current = false; clearTimeout(timer); };
  }, [jobId, entry?.version, appliedCuts, focusId, criteria]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let current = true;
    if (page && jobId) void call("voiceLibrary.results", {
      ...ref, jobId, filter: criteria, group: page.group, offset: page.index * 5,
      ...(focusId ? { focus: focusId } : {}),
      ...(snapshot?.previousFilter ? { previousFilter: snapshot.previousFilter } : {}),
    }).then((v) => {
      const group = v.groups.find((g) => g.id === page.group);
      if (current && group) setPages((old) => ({ ...old, [page.group]: { index: page.index, items: group.items, newlyVisible: v.newlyVisible } }));
    }, report);
    return () => { current = false; };
  }, [page, jobId, focusId, appliedCuts]); // eslint-disable-line react-hooks/exhaustive-deps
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
  const groups = filter !== "assembled" ? result?.groups ?? [] : [];
  const matches: Choice[] = jobId ? groups.flatMap((g) => (pages[g.id]?.items ?? g.items).map((raw) => ({ id: raw.id, raw, jobId }))) : [];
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
    <CellSearch key={searchPreset} role={role} cell={cell} color={color} local={entry.local} range={jump?.range}
      onSearch={() => { setFocus(undefined); setJobView("local"); reload(); }} />
    <CellCandidateFilters cell={cell} settings={settings} change={changeFilters} song={songFilter} onSongReset={() => setSongFilter(undefined)} />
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
            const pitch = row.universal ? t("voices.universal") : row.anchor == null ? "" : notes(row.anchor);
            const detail = [t(`voices.${row.kind}`), pitch, row.stale ? t("voices.stale") : "", row.actor === "agent" ? t("voices.agent") : "", row.raw?.speaker ?? ""].filter(Boolean).join(" · ");
            return button(c.id, row.raw?.name ?? t("voices.assembled"), detail, choice?.id === c.id,
              () => void playVoice({ ...ref, takeId: row.id }, row.raw?.id ?? row.id, row.raw?.name ?? label(cell)));
          })}
        </section>
        {filter !== "assembled" && <section>
          <h3>{t("voices.suggestions")}</h3>
          <Segmented<JobView> value={shown} onChange={(value) => { setFocus(undefined); setJobView(value); }} label={t("voices.resultsView")} options={[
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
              void call("voiceLibrary.search", { roleId: role.id, color, fromJobId: jobId }).then((started) => {
                setRescanJob(started.finished_at ? null : started.id);
                setFocus(undefined);
                setJobView(shown);
                reload();
              }, (error) => { setRescanJob(null); report(error); });
            }}>{t("voices.candidateFilter.rescan")}</Button>
          </div>}
          {result && !groups.length && <small>{t(result.filtered ? "voices.filtered" : result.coverage.unavailable && result.coverage.unavailable === result.coverage.included ? "voices.noUsable" : "voices.noMatch")}</small>}
          {!job && <small>{t("voices.noSearch")}</small>}
          {groups.map((group) => {
            const index = pages[group.id]?.index ?? 0;
            const size = job?.options.octaveSize ?? 12;
            const groupLabel = group.id === "unknown" ? t("voices.unknownPitch")
              : group.low === 0 && group.high === 127 ? t("voices.plan.allBands")
              : group.low === 0 && group.high != null ? `≤ ${notes(group.high)}`
              : group.high === 127 && group.low != null ? `≥ ${notes(group.low)}`
              : `${notes(group.low ?? Number(group.id))}–${notes(group.high ?? Math.min(127, Number(group.id) + size - 1))}`;
            return <div className={s.group} key={group.id}>
              <div className={s.groupTitle}><b>{groupLabel}</b><span className="num">{group.count}</span></div>
              {(pages[group.id]?.items ?? group.items).map((row) => {
                const newlyVisible = (pages[group.id]?.newlyVisible ?? result?.newlyVisible)?.includes(row.id);
                const detail = [row.midi == null ? t("voices.unknownPitch") : notes(row.midi), candidateDuration(row), row.speaker,
                  row.issues?.length ? t("voices.pending") : "", newlyVisible ? t("voices.candidateFilter.new") : ""].filter(Boolean).join(" · ");
                return button(row.id, row.name, detail, choice?.id === row.id,
                  () => jobId && void playVoice({ ...ref, candidate: { jobId, candidateId: row.id } }, row.id, row.name));
              })}
              {group.count > 5 && <div className={s.actions}>
                <Button variant="flat" size="sm" aria-label={t("voices.prev")} icon={<ChevronLeft />} isDisabled={index === 0} onPress={() => setPage({ group: group.id, index: index - 1 })} />
                <small className="num">{index + 1} / {Math.ceil(group.count / 5)}</small>
                <Button variant="flat" size="sm" aria-label={t("voices.nextPage")} icon={<ChevronRight />} isDisabled={(index + 1) * 5 >= group.count} onPress={() => setPage({ group: group.id, index: index + 1 })} />
              </div>}
            </div>;
          })}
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
            roleId={role.id} cell={cell} color={color} page={draftPage} take={editor === "assembly" ? null : take} disabled={disabled} edit={edit} />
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
        {!editor && take && role.colors.length > 1 && <Select label={t("voices.shareColor")} testId="voice-library-share-color" value="" onChange={(targetColor) => {
          if (targetColor) void edit({ op: "share", takeId: take.id, targetColor });
        }} options={[{ id: "", label: t("voices.shareColor") }, ...role.colors.filter((c) => !take.colors.includes(c.id))
          .map((c) => ({ id: c.id, label: c.id === "main" ? t("voices.mainColor") : c.name }))]} isDisabled={disabled} />}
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
        {!editor && take && <AnchorEditor key={take.id} take={take} entry={entry} disabled={disabled || take.stale} edit={edit} />}
        {!editor && entry.regions.length > 0 && <Regions entry={entry} edit={edit} disabled={disabled} />}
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

function CellSearch({ role, cell, color, local, range, onSearch }: {
  role: VoiceLibraryRole; cell: string; color: string; local: VoiceLibraryJob | null; range: ReviewJump["range"]; onSearch: () => void;
}) {
  const [options, setOptions] = useState<VoiceLibraryOptions | null>(null);
  const [scope, setScope] = useState<VoiceLibraryScope | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const current = options ?? { ...local?.options, ...range };
  const scopeValue = scope ?? local?.scope ?? role.scope ?? {};
  const number = (key: "minMs" | "minConsonantMs" | "minMidi" | "maxMidi" | "targetMidi" | "octaveSize", def: number | null, max: number) =>
    <label key={key}>{t(`voices.settings.${key}`)}<OptionalNumber value={current[key] ?? def} min={0} max={max}
      label={t(`voices.settings.${key}`)} onChange={(v) => {
        const next = { ...current };
        if (v == null) delete next[key];
        else next[key] = key === "octaveSize" ? Math.max(1, Math.round(v)) : v;
        setOptions(next);
      }} /></label>;
  const submit = () => {
    setSubmitting(true);
    void call("voiceLibrary.search", { roleId: role.id, color, keys: [cell], options: current, scope: scopeValue }).then(onSearch, report).finally(() => setSubmitting(false));
  };
  return <div className={s.search}>
    <Button size="sm" icon={<Search />} variant="primary" isDisabled={role.archived || submitting} onPress={submit} data-testid="voice-library-search">{t("voices.searchCell")}</Button>
    <Disclosure title={t("voices.searchSettings")} defaultOpen={!!range}>
      <div className={s.fields}>
        {number("minMs", 80, 5000)}{number("minConsonantMs", 15, 5000)}
        {number("minMidi", null, 127)}{number("maxMidi", null, 127)}{number("targetMidi", null, 127)}{number("octaveSize", 12, 24)}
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

function AnchorEditor({ take, entry, disabled, edit }: { take: VoiceLibraryTake; entry: VoiceLibraryEntry; disabled: boolean; edit: (p: Edit) => Promise<boolean> }) {
  const [pitch, setPitch] = useState<number | null>(take.anchor ?? (take.raw?.midi == null ? null : Math.round(take.raw.midi)));
  return <div className={s.actions}>
    <OptionalNumber value={pitch} label={t("voices.anchorPitch")} placeholder={t("voices.anchorPitch")} min={0} max={127} onChange={setPitch} width={124} />
    <Button size="sm" isDisabled={disabled || pitch == null} onPress={() => void edit({ op: "anchor", takeId: take.id, midi: Math.round(pitch!) })}>{t("voices.anchor")}</Button>
    {take.raw?.midi == null && /^[A-Za-z]+$/u.test(entry.key) && !["a", "i", "u", "e", "o", "N"].includes(entry.key) && <Button size="sm" isDisabled={disabled}
      onPress={() => void edit({ op: "anchor", takeId: take.id, universal: true })}>{t("voices.universal")}</Button>}
    {(take.anchor != null || take.universal) && <Button size="sm" variant="flat" isDisabled={disabled}
      onPress={() => void edit({ op: "anchor", takeId: take.id, midi: null })}>{t("voices.clearAnchor")}</Button>}
  </div>;
}

function Regions({ entry, edit, disabled }: { entry: VoiceLibraryEntry; edit: (p: Edit) => Promise<boolean>; disabled: boolean }) {
  return <Disclosure title={t("voices.regions")} defaultOpen>
    {entry.regions.map((region, i) => {
      const next = entry.regions[i + 1];
      const take = entry.takes.find((t) => t.id === region.takeId);
      return <div className={s.actions} key={region.takeId}>
        <span className="num">{notes(region.low)}–{notes(region.high)}</span>
        <span data-user-data>{take?.raw?.name ?? t("voices.assembled")}</span>
        {next && <Boundary key={`${region.takeId}:${next.takeId}:${next.low}`} value={next.low} disabled={disabled} save={(midi) => {
          void edit({ op: "boundary", leftId: region.takeId, rightId: next.takeId, midi });
        }} />}
      </div>;
    })}
  </Disclosure>;
}

function Boundary({ value, save, disabled }: { value: number; save: (v: number | null) => void; disabled: boolean }) {
  const [midi, setMidi] = useState<number | null>(value);
  return <>
    <OptionalNumber value={midi} onChange={setMidi} label={t("voices.boundary")} min={1} max={127} width={70} />
    <Button size="sm" isDisabled={disabled || midi == null || midi === value} onPress={() => save(Math.round(midi!))}>{t("voices.boundary")}</Button>
    <Button size="sm" variant="flat" isDisabled={disabled} onPress={() => save(null)}>{t("voices.midpoint")}</Button>
  </>;
}
