import { useEffect, useState } from "react";
import { call } from "../api/core";
import type { SourceRow } from "../api/types";
import { Button } from "../components/Button";
import { Callout } from "../components/Controls";
import { Select, TextField } from "../components/Fields";
import { t } from "../i18n";
import { reportError, type WorkbenchProps } from "./VoicebankTypes";
import { VoicebankSamplePicker } from "./VoicebankSamplePicker";
import s from "./Tools.module.css";

const ALL = "*";

export function VoicebankScope({ project, busy, update, collect }: WorkbenchProps) {
  const [scope, setScope] = useState(project.scope);
  const [picking, setPicking] = useState(false);
  const [base, setBase] = useState(() => JSON.stringify(project.scope));
  const [sources, setSources] = useState<SourceRow[]>([]);
  const changed = base !== JSON.stringify(project.scope);
  const dirty = JSON.stringify(scope) !== base;
  useEffect(() => {
    let active = true;
    void call("sources.list").then((rows) => { if (active) setSources(rows); }, reportError);
    return () => { active = false; };
  }, []);

  return (
    <section className={s.section}>
      <h3>{t("voicebank.scope")}</h3>
      <p className={s.hint}>{t(project.kind === "utau" ? "voicebank.scopeHint" : "voicebank.scopeCorpusHint")}</p>
      {changed ? <Callout tone="warn">{t("voicebank.changed")}</Callout> : null}
      <div className={s.fields}>
        <div>
          <span>{t("voicebank.scopeText")}</span>
          <TextField label={t("voicebank.scopeText")} value={scope.text ?? ""} onChange={(text) => setScope({ ...scope, text })} testId="voicebank-scope-text" isDisabled={busy} />
        </div>
        <div>
          <span>{t("voicebank.scopeTags")}</span>
          <TextField label={t("voicebank.scopeTags")} value={scope.expr ?? ""} onChange={(expr) => setScope({ ...scope, expr })} testId="voicebank-scope-tags" isDisabled={busy} />
        </div>
        <div>
          <span>{t("voicebank.scopeSource")}</span>
          <Select label={t("voicebank.scopeSource")} value={scope.sourceId ?? ALL} onChange={(sourceId) => setScope({ ...scope, sourceId: sourceId === ALL ? null : sourceId })}
            options={[{ id: ALL, label: t("voicebank.scopeAnySource") }, ...sources.map((source) => ({
              id: source.id, label: [source.work, source.episode].filter(Boolean).join(" · ") || source.path.split(/[/\\]/u).at(-1) || source.id,
            }))]} isDisabled={busy} testId="voicebank-scope-source" />
        </div>
      </div>
      <div className={s.row}>
        <span className={s.hint} data-testid="voicebank-pinned-samples">
          {scope.sampleIds === undefined ? t("voicebank.samplesByScope") : t("voicebank.samplesPinned", { n: scope.sampleIds.length })}
        </span>
        {dirty ? <span className={s.hint} role="status">{t("voicebank.scopeDraft")}</span> : null}
        <Button size="sm" isDisabled={busy || changed} onPress={() => setPicking(true)} data-testid="voicebank-pick-samples">{t("voicebank.pickSamples")}</Button>
        {scope.sampleIds !== undefined ? <Button size="sm" variant="flat" isDisabled={busy || changed} onPress={() => {
          const { sampleIds: _sampleIds, ...rest } = scope;
          setScope(rest);
        }} data-testid="voicebank-clear-pins">{t("voicebank.clearPins")}</Button> : null}
      </div>
      {picking ? <VoicebankSamplePicker selected={scope.sampleIds ?? []} onClose={() => setPicking(false)} onApply={(sampleIds) => {
        setScope({ ...scope, sampleIds });
        setPicking(false);
      }} /> : null}
      <div className={s.btns}>
        <Button size="sm" variant="primary" isDisabled={busy || changed || !dirty} onPress={() => {
          const { text, expr, sourceId, ...rest } = scope;
          const value = { ...rest, ...(text?.trim() ? { text: text.trim() } : {}), ...(expr?.trim() ? { expr: expr.trim() } : {}), ...(sourceId ? { sourceId } : {}) };
          void update({ scope: value }, project.version).then((next) => {
            if (next) {
              setBase(JSON.stringify(next.scope));
              setScope(next.scope);
            }
          });
        }} data-testid="voicebank-scope-save">{t("voicebank.saveScope")}</Button>
        <Button size="sm" isDisabled={busy || changed || dirty} onPress={collect} data-testid="voicebank-collect">{t("voicebank.collect")}</Button>
        <Button size="sm" isDisabled={busy || !Object.keys(scope).length} onPress={() => setScope({})}>{t("voicebank.scopeAll")}</Button>
        {dirty || changed ? <Button size="sm" variant="flat" onPress={() => {
          setBase(JSON.stringify(project.scope));
          setScope(project.scope);
        }}>{t("voicebank.resetDraft")}</Button> : null}
      </div>
    </section>
  );
}
