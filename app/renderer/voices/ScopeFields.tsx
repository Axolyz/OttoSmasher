import { useEffect, useState } from "react";
import { call } from "../api/core";
import type { VoiceLibraryScope } from "../api/types";
import { Select, TextField } from "../components/Fields";
import { t } from "../i18n";
import { report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

export function ScopeFields({ scope, change }: { scope: VoiceLibraryScope; change: (v: VoiceLibraryScope) => void }) {
  const [sources, setSources] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    void call("sources.list").then((rows) => setSources(rows.map((row) => ({ id: row.id, label: row.rel_path ?? row.path.split(/[/\\]/u).at(-1) ?? row.id }))), report);
  }, []);
  const filters = scope.filters ?? {};
  const filter = (field: "text" | "expr" | "sourceId", value: string) => {
    const next = { ...filters };
    if (value) next[field] = value;
    else delete next[field];
    change({ ...scope, filters: next });
  };
  return <div className={s.fields}>
    <label>{t("voices.scopeText")}<TextField label={t("voices.scopeText")} value={filters.text ?? ""} onChange={(v) => filter("text", v)} /></label>
    <label>{t("voices.scopeTags")}<TextField label={t("voices.scopeTags")} value={filters.expr ?? ""} onChange={(v) => filter("expr", v)} /></label>
    <label>{t("voices.scopeSource")}<Select label={t("voices.scopeSource")} value={filters.sourceId ?? ""} onChange={(v) => filter("sourceId", v)}
      options={[{ id: "", label: t("voices.allSources") }, ...sources]} /></label>
    <label>{t("voices.scopeIds")}<TextField label={t("voices.scopeIds")} value={scope.sampleIds?.join(", ") ?? ""} onChange={(v) => {
      const ids = v.trim().split(/[\s,]+/u).filter(Boolean);
      change({ ...scope, sampleIds: ids.length ? ids : undefined });
    }} /></label>
  </div>;
}
