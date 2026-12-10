import { useMemo, useState } from "react";
import { Chips } from "../components/Controls";
import { Suggest } from "../components/Fields";
import { t } from "../i18n";
import s from "./VoiceLibrary.module.css";

export type ScopeOption = { id: string; label: string; detail?: string; search?: string };

function normalized(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase();
}

/** Keep typed search text separate from the IDs explicitly selected by the user. */
export function ScopePicker({ options, ids, change, multiple = false, label, placeholder, testId }: {
  options: ScopeOption[];
  ids: string[];
  change: (ids: string[]) => void;
  multiple?: boolean;
  label: string;
  placeholder: string;
  testId?: string;
}) {
  const [query, setQuery] = useState("");
  const result = useMemo(() => {
    const terms = normalized(query).trim().split(/\s+/u).filter(Boolean);
    const matches = options.filter((o) => !ids.includes(o.id) && terms.every((term) =>
      normalized(`${o.label} ${o.detail ?? ""} ${o.search ?? ""}`).includes(term)));
    return { rows: matches.slice(0, 25), total: matches.length };
  }, [options, ids, query]);
  const picked = ids.map((id) => ({ id, v: options.find((o) => o.id === id)?.label ?? id }));
  return <div className={s.scopePicker}>
    {picked.length > 0 && <Chips label={label} testId={testId ? `${testId}-picked` : undefined} items={picked} onRemove={(id) => change(ids.filter((item) => item !== id))} />}
    {(multiple || !picked.length) && <Suggest label={label} placeholder={placeholder} query={query} onQuery={setQuery}
      testId={testId} onPick={(id) => change(multiple ? [...ids, id] : [id])}
      groups={result.rows.length ? [{ id: "matches", title: label, items: result.rows }] : []}
      footer={result.total > result.rows.length ? t("voices.moreMatches", { n: result.total }) : undefined} />}
  </div>;
}
