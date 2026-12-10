import { useEffect, useState } from "react";
import { call } from "../api/core";
import type { SourceRow, VoiceLibraryScope } from "../api/types";
import { TextField } from "../components/Fields";
import { t } from "../i18n";
import { ScopePicker, type ScopeOption } from "./ScopePicker";
import { report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

export function sourceOption(row: SourceRow): ScopeOption {
  const file = row.path.split(/[/\\]/u).at(-1) ?? row.id;
  const title = [row.work, row.episode].filter(Boolean).join(" · ");
  return { id: row.id, label: title || file, detail: title ? file : undefined, search: row.rel_path ?? file };
}

export function PeopleField({ scope, change }: { scope: VoiceLibraryScope; change: (v: VoiceLibraryScope) => void }) {
  const [people, setPeople] = useState<ScopeOption[]>([]);
  useEffect(() => {
    void call("tags.list").then((rows) => setPeople(rows.flatMap((row) => {
      if (!row.tag.startsWith("character:")) return [];
      return [{ id: row.tag.slice(10), label: row.tag.slice(10), detail: row.samples ? t("voices.sampleCount", { n: row.samples }) : undefined }];
    })), report);
  }, []);
  const filters = scope.filters ?? {};
  const tags = filters.tags ?? { facets: [] };
  const facets = tags.facets ?? [];
  const selected = facets.find((f) => f.facet === "person")?.values ?? [];
  const pick = (ids: string[]) => {
    const rest = facets.filter((f) => f.facet !== "person");
    const next = ids.length ? [...rest, { facet: "person" as const, values: ids, single: true }] : rest;
    change({ ...scope, filters: { ...filters, tags: { ...tags, facets: next } } });
  };
  return <div className={s.scopeField}>
    <span>{t("voices.character")}</span>
    <ScopePicker options={people} ids={selected} change={pick} multiple label={t("voices.character")}
      placeholder={t("voices.findCharacter")} testId="voice-library-character" />
  </div>;
}

export function ScopeFields({ scope, change, hidePeople = false }: {
  scope: VoiceLibraryScope; change: (v: VoiceLibraryScope) => void; hidePeople?: boolean;
}) {
  const [sources, setSources] = useState<ScopeOption[]>([]);
  useEffect(() => {
    void call("sources.list").then((rows) => setSources(rows.map(sourceOption)), report);
  }, []);
  const filters = scope.filters ?? {};
  const filter = (field: "text" | "expr" | "sourceId", value: string) => {
    const next = { ...filters };
    if (value) next[field] = value;
    else delete next[field];
    change({ ...scope, filters: next });
  };
  return <div className={s.fields}>
    {!hidePeople && <PeopleField scope={scope} change={change} />}
    <label>{t("voices.scopeText")}<TextField label={t("voices.scopeText")} value={filters.text ?? ""} onChange={(v) => filter("text", v)} /></label>
    <label>{t("voices.scopeTags")}<TextField label={t("voices.scopeTags")} value={filters.expr ?? ""} onChange={(v) => filter("expr", v)} /></label>
    <div className={s.scopeField}>
      <span>{t("voices.scopeSource")}</span>
      <ScopePicker label={t("voices.scopeSource")} placeholder={t("voices.findSource")} testId="voice-library-scope-source"
        ids={filters.sourceId ? [filters.sourceId] : []} options={sources} change={(ids) => filter("sourceId", ids[0] ?? "")} />
    </div>
    <label>{t("voices.scopeIds")}<TextField label={t("voices.scopeIds")} value={scope.sampleIds?.join(", ") ?? ""} onChange={(v) => {
      const ids = v.trim().split(/[\s,]+/u).filter(Boolean);
      const next = { ...scope };
      if (ids.length) next.sampleIds = ids;
      else delete next.sampleIds;
      change(next);
    }} /></label>
  </div>;
}
