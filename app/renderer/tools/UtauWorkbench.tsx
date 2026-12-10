import { Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { call, type Result } from "../api/core";
import type { VoicebankOto } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Checkbox, EmptyState, Segmented, Stats } from "../components/Controls";
import { NumberField, TextArea, TextField } from "../components/Fields";
import { PagedTable, type TableColumn } from "../components/PagedTable";
import { SplitPane } from "../components/SplitPane";
import { hasKey, t } from "../i18n";
import { noteName } from "../pitch";
import type { Layer } from "../sources/Timeline";
import { ReviewWave } from "./VoicebankReview";
import { VoicebankScope } from "./VoicebankScope";
import type { UtauSearchOptions, VoicebankCandidate, VoicebankProject, VoicebankSlot, WorkbenchProps } from "./VoicebankTypes";
import { useVoicebankDraft } from "./useVoicebankDraft";
import s from "./Tools.module.css";

const OTO_FIELDS = ["offset", "consonant", "cutoff", "preutter", "overlap"] as const;

export function issueText(issue: string): string {
  const key = `voicebank.issue.${issue}`;
  return hasKey(key) ? t(key) : t("voicebank.issue.unspecified", { issue });
}

export function reviewerLabel(actor: string, session?: string): string {
  if (actor === "agent" && session) return t("voicebank.reviewerSession", { session });
  return t(actor === "agent" ? "voicebank.reviewerAgent" : actor === "script" ? "voicebank.reviewerScript" : "voicebank.reviewerHuman");
}

function status(slot?: VoicebankSlot): string {
  if (!slot) return t("voicebank.slotMissing");
  if (slot.stale) return t("voicebank.stale");
  if (slot.approved) return t("voicebank.approved");
  if (slot.candidates.length) return t("voicebank.slotCandidates", { n: slot.candidates.length });
  return t("voicebank.slotMissing");
}

type AliasRow = { id: string; alias: string; slots: Map<string, VoicebankSlot> };

export function UtauWorkbench(props: WorkbenchProps & { review: boolean }) {
  const { project, busy, search } = props;
  const [slotId, setSlotId] = useState<string | null>(null);
  const [takeId, setTakeId] = useState<string | null>(null);
  const [ratio, setRatio] = useState(0.39);
  const [only, setOnly] = useState<"all" | "pending" | "missing">("all");
  const [rangeKey, setRangeKey] = useState(0);
  const selected = project.slots.find((slot) => slot.id === slotId);
  const requested = takeId ?? (selected?.stale ? selected.selected?.id : null);
  const activeTake = selected?.candidates.find((take) => take.id === requested) ?? selected?.selected ?? selected?.candidates[0];

  const openSlot = (slot: VoicebankSlot) => {
    setSlotId(slot.id);
    setTakeId(null);
  };
  const nextSlot = () => {
    const available = project.slots.filter((slot) => slot.id !== slotId && (!slot.approved || slot.stale) && slot.candidates.length);
    const index = project.slots.findIndex((slot) => slot.id === slotId);
    const next = available.find((slot) => project.slots.indexOf(slot) > index) ?? available[0];
    if (next) openSlot(next);
  };
  const tableRows = useMemo(() => {
    const byAlias = new Map<string, AliasRow>(project.aliases.map(({ alias }) => [alias, { id: alias, alias, slots: new Map() }]));
    for (const slot of project.slots) byAlias.get(slot.alias)?.slots.set(slot.registerId, slot);
    return [...byAlias.values()].filter((row) => only === "all" || [...row.slots.values()].some((slot) => only === "pending" ? (!slot.approved || slot.stale) : !slot.candidates.length));
  }, [project.aliases, project.slots, only]);

  if (!props.review) return <><VoicebankScope {...props} /><UtauProfile {...props} /></>;

  const columns: TableColumn<AliasRow>[] = [
    { id: "alias", label: t("voicebank.alias"), isRowHeader: true, width: "6rem", render: (row) => <span lang="ja" data-user-data>{row.alias}</span> },
    ...project.registers.map((register): TableColumn<AliasRow> => ({
      id: register.id,
      label: register.name,
      render: (row) => {
        const slot = row.slots.get(register.id);
        return slot ? <Button size="sm" variant={slot.id === slotId ? "primary" : "flat"} onPress={() => openSlot(slot)}
          aria-label={t("voicebank.slotLabel", { alias: row.alias, register: register.name, status: status(slot) })} data-testid="voicebank-slot">{status(slot)}</Button> : status();
      },
    })),
  ];
  const approved = project.slots.filter((slot) => slot.approved && !slot.stale).length;
  return (
    <>
      <UtauSearchSettings key={JSON.stringify(project.searchOptions)} saved={project.searchOptions} busy={busy} search={search} />
      <div className={s.toolbar}>
        <div className={s.btns}>
          <Segmented value={only} onChange={setOnly} label={t("voicebank.showSlots")} size="sm" wrap options={[
            { id: "all", label: t("voicebank.all") }, { id: "pending", label: t("voicebank.pending") }, { id: "missing", label: t("voicebank.slotMissing") },
          ]} />
        </div>
        <Stats items={[{ n: approved, label: t("voicebank.approved") }, { n: project.slots.length - approved, label: t("voicebank.pending") }]} />
      </div>
      {project.searchCoverage ? <p className={s.hint} data-testid="voicebank-coverage">{t("voicebank.coverage", { ...project.searchCoverage })}</p> : <p className={s.hint}>{t("voicebank.searchHint")}</p>}
      <SplitPane ratio={ratio} onRatio={setRatio} label={t("voicebank.splitter")}
        left={<PagedTable rows={tableRows} columns={columns} label={t("voicebank.slotTable")} pageSize={20} empty={t("voicebank.slotEmpty")} />}
        right={<section className={s.regions}>
          {selected ? <>
            <h3 lang="ja" data-user-data>{selected.alias} · {project.registers.find((register) => register.id === selected.registerId)?.name}</h3>
            {selected.stale ? <Callout tone="warn">{t("voicebank.slotStale")}</Callout> : null}
            {selected.reviewer ? <p className={s.hint}>{reviewerLabel(selected.reviewer.actor, selected.reviewer.session)}</p> : null}
            <div className={s.candidates}>{selected.candidates.map((take) => (
              <Button key={take.id} size="sm" variant={take.id === activeTake?.id ? "primary" : "secondary"} data-testid="voicebank-candidate" onPress={() => setTakeId(take.id)}>
                <span lang="ja" data-user-data>{take.text}</span>
                {take.midi !== null ? <span className="mono">{noteName(Math.round(take.midi))}</span> : null}
                <span>{t("voicebank.vowelLength", { ms: Math.round((take.end - take.onset) * 1000) })}</span>
              </Button>
            ))}</div>
            {activeTake ? <UtauTake key={`${selected.id}:${activeTake.id}:${takeId ?? "current"}:${rangeKey}`} project={project} slot={selected} take={activeTake} busy={busy} update={props.update} onSaved={(approve) => {
              setRangeKey((key) => key + 1);
              if (approve) nextSlot();
            }} /> : <EmptyState size="inline" title={t("voicebank.noCandidate")} body={t("voicebank.noCandidateHint")} />}
          </> : <EmptyState size="inline" title={t("voicebank.slotPrompt")} body={t("voicebank.slotPromptHint")} />}
        </section>}
      />
    </>
  );
}

function UtauSearchSettings({ saved, busy, search }: {
  saved: UtauSearchOptions;
  busy: boolean;
  search: WorkbenchProps["search"];
}) {
  const [options, setOptions] = useState(saved);
  return (
    <section className={s.section}>
      <h3>{t("voicebank.searchSettings")}</h3>
      <p className={s.hint}>{t("voicebank.searchSettingsHint")}</p>
      <div className={s.row}>
        <span>{t("voicebank.minVowelMs")}</span>
        <div data-testid="voicebank-min-vowel">
          <NumberField label={t("voicebank.minVowelMs")} value={options.minVowelMs} minValue={45} step={1}
            isDisabled={busy} onChange={(minVowelMs) => setOptions({ ...options, minVowelMs })} />
        </div>
        <Segmented value={options.priority} label={t("voicebank.searchPriority")}
          onChange={(priority) => setOptions({ ...options, priority })} options={[
            { id: "duration", label: t("voicebank.preferDuration"), isDisabled: busy },
            { id: "stability", label: t("voicebank.preferStability"), isDisabled: busy },
          ]} />
      </div>
      <div className={s.row}>
        <Checkbox label={t("voicebank.preferTargetPitch")} isSelected={options.preferTargetPitch} isDisabled={busy}
          onChange={(preferTargetPitch) => setOptions({ ...options, preferTargetPitch })}>{t("voicebank.preferTargetPitch")}</Checkbox>
        <Button variant="primary" icon={<Search />} isDisabled={busy} onPress={() => search?.(options)} data-testid="voicebank-search">{t("voicebank.search")}</Button>
      </div>
    </section>
  );
}

function UtauProfile({ project, busy, update }: WorkbenchProps) {
  const [aliases, setAliases] = useState(() => project.aliases.map((entry) => `${entry.alias}\t${entry.phones.join(" ")}`).join("\n"));
  const [registers, setRegisters] = useState(project.registers);
  const configKey = (source: VoicebankProject) => JSON.stringify([source.aliases, source.registers]);
  const [base, setBase] = useState(() => configKey(project));
  const changed = base !== configKey(project);
  const [presets, setPresets] = useState<Result<"voicebanks.presets"> | null>(null);
  useEffect(() => {
    let active = true;
    void call("voicebanks.presets").then((value) => { if (active) setPresets(value); }, () => undefined);
    return () => { active = false; };
  }, []);

  const preset = (name: "vowels" | "cv") => {
    if (presets) setAliases(presets[name].map((entry) => `${entry.alias}\t${entry.phones.join(" ")}`).join("\n"));
  };
  const entries = aliases.trim().split("\n").map((line) => line.trim().split(/\s+/u));
  const exact = entries.length > 0 && entries.every((line) => line.length >= 2) && new Set(entries.map((line) => line[0])).size === entries.length;
  const sorted = [...registers].sort((a, b) => a.minMidi - b.minMidi);
  const valid = sorted.length > 0 && sorted.every((band, i) => band.name.trim() && band.minMidi <= band.maxMidi &&
    band.captureMinMidi <= band.captureMidi && band.captureMidi <= band.captureMaxMidi && (!i || sorted[i - 1]!.maxMidi < band.minMidi));
  return (
    <section className={s.section}>
      <h3>{t("voicebank.utauProfile")}</h3>
      {changed ? <Callout tone="warn">{t("voicebank.changed")}</Callout> : null}
      <p className={s.hint}>{t("voicebank.aliasHint")}</p>
      <div className={s.btns}>
        <Button size="sm" onPress={() => preset("vowels")} isDisabled={!presets || busy}>{t("voicebank.vowels")}</Button>
        <Button size="sm" onPress={() => preset("cv")} isDisabled={!presets || busy}>{t("voicebank.fullCv")}</Button>
      </div>
      <TextArea label={t("voicebank.aliasList")} rows={5} lang="ja" mono value={aliases} onChange={setAliases} invalid={!exact} testId="voicebank-aliases" />
      <h4>{t("voicebank.registers")}</h4>
      <p className={s.hint}>{t("voicebank.registerHint")}</p>
      {registers.map((band, index) => {
        const change = (patch: Partial<typeof band>) => setRegisters(registers.map((current) => current.id === band.id ? { ...current, ...patch } : current));
        return <div className={s.register} key={band.id}>
          <div><span>{t("voicebank.bandName")}</span><TextField label={t("voicebank.bandName")} value={band.name} onChange={(name) => change({ name })} /></div>
          {(["captureMinMidi", "captureMidi", "captureMaxMidi", "minMidi", "maxMidi"] as const).map((field) => <div key={field}>
            <span>{t(`voicebank.${field}`)} <b className="mono">{noteName(band[field])}</b></span>
            <NumberField label={t(`voicebank.${field}`)} value={band[field]} onChange={(value) => change({ [field]: value })} minValue={0} maxValue={127} step={1} />
          </div>)}
          <Button size="sm" variant="flat" icon={<X />} aria-label={t("voicebank.removeBand", { n: index + 1 })} isDisabled={registers.length === 1} onPress={() => setRegisters(registers.filter((entry) => entry.id !== band.id))} />
        </div>;
      })}
      <div className={s.btns}>
        <Button size="sm" icon={<Plus />} isDisabled={busy || registers.length >= 16 || sorted.at(-1)?.minMidi === 127} onPress={() => {
          const last = sorted.at(-1)!;
          const midi = Math.min(127, last.captureMidi + 12);
          const nextStart = Math.min(127, Math.max(last.minMidi + 1, Math.round((last.captureMidi + midi) / 2)));
          setRegisters([...registers.map((band) => band.id === last.id ? { ...band, maxMidi: Math.min(band.maxMidi, nextStart - 1) } : band),
            { id: crypto.randomUUID(), name: midi === last.captureMidi ? `MIDI-${registers.length + 1}` : noteName(midi), captureMidi: midi,
              captureMinMidi: Math.max(0, midi - 3), captureMaxMidi: Math.min(127, midi + 3), minMidi: nextStart, maxMidi: 127 }]);
        }}>{t("voicebank.addBand")}</Button>
        <Button variant="primary" size="sm" isDisabled={busy || changed || !exact || !valid} data-testid="voicebank-profile-save" onPress={() => {
          void update({ aliases: entries.map(([alias, ...phones]) => ({ alias: alias!, phones })), registers }, project.version).then((next) => {
            if (next) { setBase(configKey(next)); setRegisters(next.registers); }
          });
        }}>{t("voicebank.saveProfile")}</Button>
        {changed ? <Button size="sm" variant="flat" onPress={() => {
          setBase(configKey(project));
          setAliases(project.aliases.map((entry) => `${entry.alias}\t${entry.phones.join(" ")}`).join("\n"));
          setRegisters(project.registers);
        }}>{t("voicebank.resetDraft")}</Button> : null}
      </div>
    </section>
  );
}

function draftOto(take: VoicebankCandidate, start: number, end: number): VoicebankOto {
  const preutter = Math.max(0, Math.min(end, take.onset) - start) * 1000;
  return { offset: 0, consonant: preutter + ((end - start) * 1000 - preutter) * 0.25, cutoff: 0, preutter, overlap: 0 };
}

function UtauTake(props: {
  project: VoicebankProject;
  slot: VoicebankSlot;
  take: VoicebankCandidate;
  busy: boolean;
  update: WorkbenchProps["update"];
  onSaved: (approved: boolean) => void;
}) {
  const { take, slot } = props;
  const [baseline] = useState(slot);
  const usingSaved = !baseline.stale && baseline.selected?.id === take.id;
  const initial = usingSaved ? baseline.selected! : take;
  const baselineKey = JSON.stringify(baseline);
  const changed = JSON.stringify(slot) !== baselineKey;
  const initialDraft = {
    range: { a: initial.start, b: initial.end },
    oto: usingSaved && baseline.oto ? baseline.oto : draftOto(take, initial.start, initial.end),
  };
  const draft = useVoicebankDraft(`voicebank.${props.project.id}.utau.${slot.id}.${take.id}`, baselineKey, initialDraft);
  const { range, oto } = draft.value;
  const dirty = JSON.stringify(draft.value) !== JSON.stringify(initialDraft);
  const editing = draft.ready && !props.busy && !changed;
  const offset = range.a + oto.offset / 1000;
  const end = oto.cutoff >= 0 ? range.b - oto.cutoff / 1000 : offset - oto.cutoff / 1000;
  const point = (field: typeof OTO_FIELDS[number], time: number) => ({ a: time, b: time, label: t(`voicebank.oto.${field}`), tone: "line" as const });
  const lanes: Layer[] = [
    { id: "oto-window", label: t("voicebank.otoWindow"), bands: [point("offset", offset), point("cutoff", end)] },
    { id: "oto-timing", label: t("voicebank.otoTiming"), bands: [
      point("overlap", offset + oto.overlap / 1000), point("preutter", offset + oto.preutter / 1000), point("consonant", offset + oto.consonant / 1000),
    ] },
  ];
  const usable = !slot.stale || slot.candidates.some((candidate) => candidate.id === take.id);
  const valid = range.a <= take.onset && take.onset < range.b && offset >= range.a && end >= offset && end <= range.b + 0.000001 &&
    oto.preutter >= 0 && oto.consonant >= oto.preutter && offset + oto.consonant / 1000 <= end + 0.000001 && oto.overlap <= oto.preutter;
  const save = (approve: boolean) => void props.update({ slot: { id: slot.id, selectedId: take.id, start: range.a, end: range.b, oto, approve } }, props.project.version).then((next) => {
    if (next) {
      draft.discard();
      props.onSaved(approve);
    }
  });
  return (
    <>
      <div className={s.evidence}>
        {take.spread !== null ? <span>{t("voicebank.spread", { n: Math.round(take.spread) })}</span> : null}
        {take.coverage !== null ? <span>{t("voicebank.voicing", { n: Math.round(take.coverage * 100) })}</span> : null}
        <span data-user-data>{take.speaker}</span>
      </div>
      {take.issues.length ? <Callout tone="warn"><ul>{take.issues.map((issue) => <li key={issue}>{issueText(issue)}</li>)}</ul></Callout> : null}
      {changed ? <Callout tone="warn">{t("voicebank.changed")}</Callout> : null}
      {dirty && !changed ? <p className={s.hint}>{t("voicebank.localDraft")}</p> : null}
      <ReviewWave region={{ ...take, name: take.text }} range={range} context={take.contextRange} rangeDisabled={!editing}
        onRange={(range) => draft.patch({ range })} lanes={lanes} />
      {!valid ? <Callout tone="warn">{t("voicebank.badOto")}</Callout> : null}
      <div className={s.fields}>
        {OTO_FIELDS.map((field) => <div key={field}><span>{t(`voicebank.oto.${field}`)}</span><NumberField label={t(`voicebank.oto.${field}`)}
          value={oto[field]} isDisabled={!editing} onChange={(value) => draft.patch({ oto: { ...oto, [field]: value } })} /></div>)}
      </div>
      <div className={s.btns}>
        <Button size="sm" variant="flat" isDisabled={!editing} onPress={() => draft.patch({ oto: draftOto(take, range.a, range.b) })}>{t("voicebank.resetOto")}</Button>
        {changed || dirty ? <Button size="sm" variant="flat" isDisabled={props.busy} onPress={() => {
          draft.discard();
          props.onSaved(false);
        }}>{t(changed ? "voicebank.resetDraft" : "voicebank.discardDraft")}</Button> : null}
        <Button isDisabled={!editing || !valid || !usable} onPress={() => save(false)} data-testid="voicebank-take-save">{t("voicebank.saveDraft")}</Button>
        <Button variant="primary" isDisabled={!editing || !valid || !usable} onPress={() => save(true)} data-testid="voicebank-take-approve">{t("voicebank.approveNext")}</Button>
      </div>
    </>
  );
}
