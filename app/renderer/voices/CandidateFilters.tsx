import { useState } from "react";
import type { VoiceLibraryFilter } from "../api/types";
import { Button } from "../components/Button";
import { Disclosure, Segmented } from "../components/Controls";
import { OptionalNumber, Switch } from "../components/Fields";
import { t } from "../i18n";
import s from "./VoiceLibrary.module.css";

export type CandidateSettings = { filter?: VoiceLibraryFilter; cellFilters?: Record<string, VoiceLibraryFilter> };

export function CandidateFilterFields({ value, inherited, change, kind }: {
  value: VoiceLibraryFilter;
  inherited?: VoiceLibraryFilter;
  change: (value: VoiceLibraryFilter) => void;
  kind: "voiced" | "consonant" | "vc" | "vcv" | "pronunciations" | "transitions";
}) {
  type Metric = "minMs" | "minConsonantMs" | "minTailMs" | "maxSpread";
  const number = (name: Metric, fallback: string) =>
    <label key={name}>{t(`voices.candidateFilter.${name}`)}
      <OptionalNumber value={value[name] ?? null} onChange={(n) => {
        const next = { ...value };
        if (n == null) delete next[name];
        else next[name] = n;
        change(next);
      }} label={t(`voices.candidateFilter.${name}`)}
      placeholder={inherited?.[name] == null ? fallback : String(inherited[name])} min={0} max={5000}
      testId={`voice-library-filter-${name}`} />
    </label>;
  const consonant = kind === "vc" || kind === "consonant";
  const transition = kind === "vc" || kind === "vcv" || kind === "transitions";
  return <>
    <div className={s.fields}>
      {!consonant && number("minMs", "80")}
      {(consonant || kind === "transitions" || kind === "pronunciations") && number("minConsonantMs", kind === "consonant" ? "15" : "—")}
      {transition && number("minTailMs", "—")}
      {kind !== "consonant" && number("maxSpread", "—")}
    </div>
    <div className={s.actions}>
      <Switch label={t("voices.candidateFilter.includeIssues")} isSelected={value.includeIssues ?? inherited?.includeIssues ?? true}
        onChange={(includeIssues) => change({ ...value, includeIssues })} />
      {!!Object.keys(value).length && <Button variant="flat" size="sm" onPress={() => change({})}>{t("voices.candidateFilter.reset")}</Button>}
    </div>
  </>;
}

export function CellCandidateFilters({ cell, settings, change, onSongReset, song }: {
  cell: string; settings: CandidateSettings; change: (settings: CandidateSettings) => void;
  song?: VoiceLibraryFilter; onSongReset: () => void;
}) {
  const [scope, setScope] = useState<"cell" | "view">("cell");
  const transition = cell.includes(">");
  const voiced = /(?:^|[.>])[aiueoN]$/u.test(cell);
  const kind = transition ? voiced ? "vcv" : "vc" : voiced ? "voiced" : "consonant";
  const cellValue = settings.cellFilters?.[cell] ?? {};
  const defaults = settings.filter ?? {};
  return <Disclosure title={t("voices.candidateFilter.title")} testId="voice-library-candidate-filters">
    <Segmented<"cell" | "view"> value={scope} onChange={setScope} label={t("voices.candidateFilter.scope")} options={[
      { id: "cell", label: t("voices.candidateFilter.cell") }, { id: "view", label: t("voices.candidateFilter.view") },
    ]} />
    <CandidateFilterFields key={scope} value={scope === "cell" ? cellValue : defaults}
      inherited={scope === "cell" ? defaults : undefined} kind={scope === "cell" ? kind : transition ? "transitions" : "pronunciations"}
      change={(value) => {
        if (scope === "view") change({ ...settings, filter: value });
        else {
          const cellFilters = { ...settings.cellFilters };
          if (Object.keys(value).length) cellFilters[cell] = value;
          else delete cellFilters[cell];
          change({ ...settings, cellFilters });
        }
        if (song) onSongReset();
      }} />
    {song && <div className={s.actions}>
      <small>{t("voices.candidateFilter.songOverride", { ms: song.minMs ?? song.minTailMs ?? 0 })}</small>
      <Button size="sm" variant="flat" onPress={onSongReset}>{t("voices.candidateFilter.useCell")}</Button>
    </div>}
  </Disclosure>;
}
