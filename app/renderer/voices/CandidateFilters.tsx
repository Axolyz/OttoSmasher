import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { call } from "../api/core";
import type { VoiceLibraryFilter, VoiceLibraryJob, VoiceLibraryRole, VoiceLibraryScope } from "../api/types";
import { Button } from "../components/Button";
import { Disclosure, Segmented } from "../components/Controls";
import { OptionalNumber, Switch, TextField } from "../components/Fields";
import { t } from "../i18n";
import { noteName, parseNote } from "../pitch";
import { ScopeFields } from "./ScopeFields";
import { report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

export type CandidateSettings = { filter?: VoiceLibraryFilter; cellFilters?: Record<string, VoiceLibraryFilter> };
type Rank = NonNullable<VoiceLibraryFilter["ranking"]>;
type Props = { cell: string; value: VoiceLibraryFilter; change: (v: VoiceLibraryFilter) => void };

function voiced(cell: string) {
  return /(?:^|[.>])[aiueoN]$/u.test(cell);
}

function metric({ value, change }: Props, key: "targetMs" | "minMs" | "minConsonantMs" | "minTailMs" | "maxSpread" | "minMidi" | "maxMidi",
                label: string, placeholder = "—", compact = false) {
  return <label>{label}
    <OptionalNumber label={label} placeholder={placeholder} value={value[key] ?? null}
      min={key === "targetMs" ? 1 : key === "maxMidi" ? value.minMidi ?? 0 : 0}
      max={key === "targetMs" ? undefined : key === "minMidi" ? value.maxMidi ?? 127 : key === "maxMidi" ? 127 : 5000} width={compact ? 62 : undefined}
      testId={`voice-library-filter-${key}`} onChange={(n) => {
        const next = { ...value };
        if (n == null) delete next[key];
        else next[key] = n;
        if (key === "targetMs") {
          if (n != null && value.targetMs == null) next.ranking = "target";
          if (n == null && next.ranking === "target" && next.targetMidi == null) delete next.ranking;
        }
        change(next);
      }} />
  </label>;
}

function length(props: Props, saved: boolean) {
  const vowel = voiced(props.cell);
  const name = vowel ? "minMs" : "minConsonantMs";
  return metric(props, name, saved ? t(`voices.candidateFilter.${name}`) : t(vowel ? "voices.minVowel" : "voices.minConsonant"),
    saved ? "—" : vowel ? "80" : props.cell.includes(">") ? "—" : "15", !saved);
}

// The handoff chooser filters saved takes independently of live search.
export function CandidateFilterFields(props: Props & { saved?: boolean }) {
  const { cell, value, change, saved = true } = props;
  return <>
    <div className={s.criteriaFields}>
      {saved && length(props, true)}
      {cell.includes(">") && metric(props, "minTailMs", t("voices.candidateFilter.minTailMs"))}
      {metric(props, "maxSpread", t("voices.candidateFilter.maxSpread"))}
      {!saved && <>
        {metric(props, "minMidi", t("voices.settings.minMidi"))}
        {metric(props, "maxMidi", t("voices.settings.maxMidi"))}
        {(["previous", "next"] as const).map((key) => {
          const label = t(key === "previous" ? "voices.previous" : "voices.following");
          return <label key={key}>{label}<TextField value={value[key] ?? ""} label={label} testId={`voice-library-filter-${key}`}
            onChange={(text) => {
              const next = { ...value };
              if (text.trim()) next[key] = text.trim();
              else delete next[key];
              change(next);
            }} /></label>;
        })}
      </>}
    </div>
    <div className={s.actions}>
      <Switch label={t("voices.candidateFilter.includeIssues")} isSelected={value.includeIssues ?? true}
        onChange={(includeIssues) => change({ ...value, includeIssues })} />
      <span>{t("voices.candidateFilter.includeIssues")}</span>
      {!!Object.keys(value).length && <Button variant="flat" size="sm" onPress={() => change({})}>{t("voices.candidateFilter.reset")}</Button>}
    </div>
  </>;
}

function readTarget(text: string) {
  const n = Number(text);
  if (!text.trim()) return null;
  return Number.isFinite(n) && n >= 0 && n <= 127 ? n : parseNote(text);
}

function Target({ value, change }: Props) {
  const [draft, setDraft] = useState("");
  useEffect(() => {
    setDraft((v) => value.targetMidi == null ? "" : readTarget(v) === value.targetMidi ? v :
      Number.isInteger(value.targetMidi) ? noteName(value.targetMidi) : String(value.targetMidi));
  }, [value.targetMidi]);
  return <label>{t("voices.filterTarget")}<div className={s.pitch}>
    <TextField label={t("voices.filterTarget")} value={draft} testId="voice-library-filter-targetMidi"
      invalid={!!draft.trim() && readTarget(draft) == null} placeholder={t("voices.filterPitchHint")}
      onChange={(text) => {
        setDraft(text);
        const pitch = readTarget(text);
        if (text.trim() && pitch == null) return;
        const next = { ...value };
        if (pitch == null) {
          delete next.targetMidi;
          if (next.ranking === "pitch" || (next.ranking === "target" && next.targetMs == null)) delete next.ranking;
        } else {
          next.targetMidi = pitch;
          if (value.targetMidi == null) next.ranking = value.targetMs == null ? "pitch" : "target";
        }
        change(next);
      }} />
  </div></label>;
}

export function CellSearch({ role, cell, job, pending, settings, value, change, onSearch }: {
  role: VoiceLibraryRole; cell: string; job?: VoiceLibraryJob | null; pending: boolean; settings: CandidateSettings; value: VoiceLibraryFilter;
  change: (settings: CandidateSettings) => void; onSearch: () => void;
}) {
  const [scope, setScope] = useState<VoiceLibraryScope | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [more, setMore] = useState(false);
  const base = job?.scope ?? role.scope ?? {};
  const scopeValue = scope ?? base;
  const dirty = JSON.stringify(scopeValue) !== JSON.stringify(base);
  const custom = JSON.stringify(scopeValue) !== JSON.stringify(role.scope ?? {});
  const submit = () => {
    setSubmitting(true);
    void call("voiceLibrary.search", { roleId: role.id, keys: [cell], scope: scopeValue }).then(() => {
      setScope(null);
      onSearch();
    }, report).finally(() => setSubmitting(false));
  };
  const props: Props = { cell, value, change: (next) => change({ ...settings, cellFilters: { ...settings.cellFilters, [cell]: next } }) };
  const ranking = value.ranking ?? (value.targetMs != null ? "target" : value.targetMidi != null ? "pitch" : "duration");
  const view = settings.filter;
  const own = settings.cellFilters?.[cell];
  const extra = [value.minMidi, value.maxMidi, value.maxSpread, value.previous, value.next,
    cell.includes(">") ? value.minTailMs : undefined, value.includeIssues === false ? true : undefined].filter((x) => x != null).length;
  return <div className={s.search} data-testid="voice-library-candidate-filters">
    <div className={s.searchBar}>
      <Button size="sm" icon={<Search />} variant="primary" isDisabled={role.archived || submitting || pending} onPress={submit}
        data-testid="voice-library-search">{t("voices.searchCell")}</Button>
      {length(props, false)}
      {metric(props, "targetMs", t("pron.targetMs"), "—", true)}
      <Target {...props} />
      <Segmented<Rank> value={ranking === "voiced" && !voiced(cell) ? "duration" : ranking} label={t("voices.ranking")} size="sm" wrap
        testId="voice-library-ranking" onChange={(ranking) => props.change({ ...value, ranking })} options={[
          { id: "duration", label: t("voices.durationFirst") },
          ...(voiced(cell) ? [{ id: "voiced" as const, label: t("voices.voicedFirst") }] : []),
          { id: "stable", label: t("voices.stableFirst") },
          { id: "target", label: t("pron.target"), isDisabled: value.targetMs == null && value.targetMidi == null },
          { id: "pitch", label: t("pron.near"), isDisabled: value.targetMidi == null },
        ]} />
      <Button variant="flat" size="sm" aria-expanded={more} icon={more ? <ChevronDown /> : <ChevronRight />}
        onPress={() => setMore(!more)} data-testid="voice-more">{t("voices.moreFilters")}{extra ? ` · ${extra}` : ""}</Button>
      {view && <small>{t(own ? "voices.thisCell" : "voices.currentView")}</small>}
    </div>
    {ranking === "target" && <small className={s.keys}>{t("pron.targetHint")}</small>}
    {voiced(cell) && value.ranking === "voiced" && <small className={s.keys}>{t("voices.steadyHint")}</small>}
    {more && <div className={s.more}>
      <CandidateFilterFields {...props} saved={false} />
      <div className={s.actions}>
        <Button size="sm" data-testid="voice-apply-view" onPress={() => change({ filter: value })}>{t("voices.applyView")}</Button>
        {own && view && <Button size="sm" variant="flat" onPress={() => {
          const cellFilters = { ...settings.cellFilters };
          delete cellFilters[cell];
          change({ ...settings, cellFilters });
        }}>{t("voices.useView")}</Button>}
        <small>{t("voices.viewHint")}</small>
      </div>
    </div>}
    <Disclosure title={t(custom ? "voices.scopeCustom" : "voices.scopeSearch")} testId="voice-search-scope">
      <ScopeFields scope={scopeValue} change={setScope} />
      {custom && <Button size="sm" variant="flat" onPress={() => setScope(role.scope ?? {})}>{t("voices.scopeReset")}</Button>}
    </Disclosure>
    {dirty && <small role="status">{t("voices.scopePending")}</small>}
  </div>;
}
