import { featureLabel, Beta } from "../../components/Beta";
// 检索浮层（UI_PLAN §2.1：横跨采样库、从顶部展开，查找后自动收起变成结果标签；Esc 收起）。
// 节奏检索准备音块等数据，音高检索补测采样或整轨。准备完成只刷新数量，不重新搜索。
import { describeScope, type ScopeOrigin } from "./resultScope";
import { useEffect, useRef, useState } from "react";
import { showFailure, call, useCoreEvent } from "../../api/core";
import type { PitchSourceScope, SearchCoverage } from "../../api/types";
import { Button } from "../../components/Button";
import { Segmented } from "../../components/Controls";
import { t } from "../../i18n";
import { useApp } from "../../state/store";
import { PronunciationFields, type PronunciationDraft } from "./Pronunciation";
import { MetricsBody, type MetricsDraft } from "./MetricsComposer";
import { PitchCanvas, type PitchDraft, PitchFooter, PitchHeader, PitchInspector, usePitchCheck } from "./PitchComposer";
import s from "./Search.module.css";
import { RhythmEditor } from "./RhythmEditor";
import { SpeechCanvas, type SpeechDraft, SpeechFooter, SpeechHeader, SpeechInspector, SpeechSettings, speechProblem } from "./SpeechComposer";

export type ComposerMode = "pronunciation" | "speech" | "pitch" | "timbre" | "transient";

export function searchEntryLabel(mode: ComposerMode, group: "kind" | "hunt" = "kind") {
  const label = group === "hunt" && mode !== "pronunciation" ? t(`search.hunt.${mode}`) : t(`search.kind.${mode}`);
  return featureLabel(mode, label);
}

export function Composer(props: {
  mode: ComposerMode;
  setMode: (m: ComposerMode) => void;
  pronunciation: PronunciationDraft;
  setPronunciation: (d: PronunciationDraft) => void;
  speech: SpeechDraft;
  setSpeech: (d: SpeechDraft) => void;
  pitch: PitchDraft;
  setPitch: (d: PitchDraft) => void;
  trackResult: boolean;
  metrics: MetricsDraft;
  setMetrics: (d: MetricsDraft) => void;
  scope: PitchSourceScope;
  origin?: ScopeOrigin;
  bpm: number | null;
  running: boolean;
  onFind: () => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  const { mode } = props;
  const toast = useApp((st) => st.toast);
  const [sSel, setSSel] = useState<number | null>(null);
  const [pSel, setPSel] = useState<number | null>(null);
  const check = usePitchCheck(props.pitch);
  const [cov, setCov] = useState<SearchCoverage | null>(null);
  const tracks = mode === "pitch" && props.pitch.mode !== "samples";
  const { scope } = props;
  const rolesOnly = !tracks && !!scope.roles?.length;
  const incompatibleProject = tracks && !!scope.projectTag;
  const incompatibleSelection = tracks && (scope.orderedIds != null || scope.createdBySession != null);
  const incompatible = rolesOnly || incompatibleProject || incompatibleSelection || (tracks && (!!scope.starred || !!scope.natures?.length || !!scope.languages?.length || !!scope.metrics));
  const summary = describeScope(scope, tracks, props.origin);
  const revision = useRef(0);
  const covMode = incompatible ? null : mode === "speech" ? "speech" : mode === "pitch" ? (props.pitch.mode === "samples" ? "pitch" : "pitchSources") : null;
  const loadCov = () => {
    const request = ++revision.current;
    if (!covMode) return setCov(null);
    void call("search.coverage", { mode: covMode, scope: props.scope }).then(c => { if (request === revision.current) setCov(c); }, () => { if (request === revision.current) setCov(null); });
  };
  useEffect(() => { setCov(null); loadCov(); return () => { revision.current++; }; }, [covMode, JSON.stringify(props.scope)]); // eslint-disable-line react-hooks/exhaustive-deps
  useCoreEvent("search.coverage", () => loadCov());
  useCoreEvent("job.updated", (j) => {
    const job = j as { kind: string; status: string };
    if ((job.kind === "speech.analyze" || job.kind === "f0.measure") && job.status === "succeeded") loadCov();
  });
  const prepare = async () => {
    if (!covMode) return;
    try {
      await call("search.prepare", { mode: covMode, scope: props.scope });
      toast({ text: t("search.prepareQueued") });
    } catch (e) {
      showFailure(e);
    }
  };
  const problem = rolesOnly ? t("search.range.rolesOnly") : incompatibleProject ? t("project.pitchTracks") : incompatibleSelection ? t("search.range.samplesOnly") : incompatible ? t("search.range.conflict") : mode === "speech" ? speechProblem(props.speech) : mode === "pitch" ? (check && !check.ok ? t("search.pitch.fix") : null) : null;
  const noneReady = cov != null && cov.ready === 0;
  const preparationHint = !noneReady ? undefined
    : !cov.total ? t("search.noneReady.empty")
    : !cov.stale ? t("search.noneReady.noAnalysis")
    : t(covMode === "speech" ? "search.noneReady.speech" : "search.noneReady.pitch");
  const canFind = !rolesOnly && (mode === "pronunciation" ? props.pronunciation.text.trim().split(/\s+/u).some((x) => x && x !== "-") : (mode === "speech" || mode === "pitch") && !problem && !noneReady && (mode !== "pitch" || check?.ok === true));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        if (canFind && !props.running) props.onFind();
      } else if (e.key === "Escape" && !document.querySelector("[role=dialog]")) {
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className={s.composer} data-testid="composer" data-mode={mode}>
      <div className={s.row}>
        <Segmented<ComposerMode>
          value={mode}
          onChange={props.setMode}
          label={t("search.kind")}
          size="sm"
          options={(["speech", "pronunciation", "pitch", "timbre", "transient"] as const).map((k) => ({ id: k, label: t(`search.kind.${k}`), suffix: <Beta feature={k} />, data: { "data-testid": `composer-${k}` } }))}
        />
        {mode === "speech" ? <SpeechHeader d={props.speech} set={props.setSpeech} bpm={props.bpm} /> : null}
        {mode === "pitch" ? <PitchHeader d={props.pitch} set={props.setPitch} /> : null}
        <span className={s.grow} />
        {cov ? (
          <span className={s.muted} data-testid="search-coverage">
            {t(covMode === "speech" ? "search.coverage.speech" : covMode === "pitch" ? "search.coverage.pitch" : "search.coverage.tracks", { ready: cov.ready, total: cov.total })}
            {cov.noAnalysis ? ` · ${t("search.coverage.noAnalysis", { n: cov.noAnalysis })}` : ""}
          </span>
        ) : null}
        {cov && cov.stale > 0 ? (
          <Button size="sm" variant="flat" onPress={() => void prepare()} data-testid="search-prepare">
            {t(covMode === "speech" ? "search.prepare.speech" : "search.prepare.pitch", { n: cov.stale })}
          </Button>
        ) : null}
        {mode === "speech" ? <SpeechSettings d={props.speech} set={props.setSpeech} /> : null}
        <Button size="sm" variant="flat" onPress={props.onClose} data-testid="composer-close">
          {t("search.collapse")}
        </Button>
        {mode === "speech" || mode === "pitch" ? (
          props.running ? (
            <Button size="sm" variant="secondary" onPress={props.onCancel} data-testid="search-cancel">
              {t("search.cancel")}
            </Button>
          ) : (
            <Button size="sm" variant="primary" onPress={props.onFind} isDisabled={!canFind} data-testid="search-find" title={problem ?? preparationHint}>
              {t("search.find")} <kbd className={s.kbd}>⌘↵</kbd>
            </Button>
          )
        ) : null}
      </div>
      <div className={s.scope} title={summary} data-testid="search-scope">{summary}</div>
      {props.running ? <span className={s.muted} data-testid="search-running">{t("search.running")}</span> : null}
      {rolesOnly && mode !== "pitch" ? <span className={s.err}>{problem}</span> : mode === "speech" ? (
        <>
          {props.speech.strategy !== "free" ? <RhythmEditor d={props.speech} set={props.setSpeech} bpm={props.bpm} /> : <div className={s.cv}>
            <SpeechCanvas d={props.speech} set={props.setSpeech} sel={sSel} setSel={setSSel} />
            <SpeechInspector d={props.speech} set={props.setSpeech} sel={sSel} setSel={setSSel} />
          </div>}
          {problem ? <span className={s.err} data-testid="speech-problem">{problem}</span> : null}
          <SpeechFooter d={props.speech} set={props.setSpeech} />
        </>
      ) : null}
      {mode === "pitch" ? (
        <>
          <div className={s.cv}>
            <PitchCanvas d={props.pitch} set={props.setPitch} sel={pSel} setSel={setPSel} />
            <PitchInspector d={props.pitch} set={props.setPitch} sel={pSel} setSel={setPSel} check={check} />
          </div>
          {incompatible ? <span className={s.err}>{problem}</span> : null}
          <PitchFooter d={props.pitch} set={props.setPitch} check={check} />
        </>
      ) : null}
      {!rolesOnly && mode === "pronunciation" && <div className={s.pron} data-testid="pronunciation">
        <PronunciationFields draft={props.pronunciation} update={props.setPronunciation} running={props.running} find={props.onFind} />
        {props.running && <Button size="sm" onPress={props.onCancel} data-testid="search-cancel">{t("search.cancel")}</Button>}
      </div>}
      {!rolesOnly && (mode === "timbre" || mode === "transient") ? (
        props.trackResult ? <span className={s.err}>{t("library.tracksOnly")}</span> : <MetricsBody d={{ ...props.metrics, mode }} set={(d) => props.setMetrics({ ...d, mode })} scope={props.scope} />
      ) : null}
    </div>
  );
}
