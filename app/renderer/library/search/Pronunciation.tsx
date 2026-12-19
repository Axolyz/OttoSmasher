import { useEffect, useState } from "react";
import { call, useCoreEvent } from "../../api/core";
import type { JobSummary, PronunciationCondition, PronunciationHit, PronunciationPage, PronunciationRef, HitRefParams } from "../../api/types";
import { Button } from "../../components/Button";
import { Disclosure, Segmented } from "../../components/Controls";
import { OptionalNumber, Select, TextField } from "../../components/Fields";
import { beginDragOut } from "../../dragout";
import { exportWords } from "../../exportWords";
import { errorText, t } from "../../i18n";
import { startAudition } from "../../state/audition";
import { useApp } from "../../state/store";
import { label, notes, rankOptions, report, runDetails, type SearchRank, targetHint } from "../../voices/voiceLibrary";
import s from "./Search.module.css";

const PAGE = 20;
type Props = { roleId: string; onSave?: (key: string, ref: PronunciationRef) => void };

export type PronunciationDraft = { text: string; who: string; selection: SearchRank; rules: PronunciationCondition[] };
export const newPronunciationDraft = (): PronunciationDraft => ({ text: "", who: "", selection: "duration", rules: [] });

export function pronunciationQuery({ text, who, selection, rules }: PronunciationDraft) {
  const target = rules.some((r) => r.targetMidi != null || r.targetMs != null);
  return { phones: text, conditions: rules, rank: selection === "target" && !target ? "duration" as const : selection,
    ...(who.trim() ? { character: "character:" + who.trim() } : {}) };
}

export function PronunciationFields({ draft, update, running, find, role = false }: {
  draft: PronunciationDraft; update: (draft: PronunciationDraft) => void; running: boolean; find: () => void; role?: boolean;
}) {
  const { text, who, rules } = draft;
  const { rank } = pronunciationQuery(draft);
  const tokens = text.trim().split(/\s+/u).filter((x) => x && x !== "-");
  const pitched = rules.some((r) => r.targetMidi != null);
  const timed = rules.some((r) => r.targetMs != null);
  const ready = tokens.length > 0;
  return <>
    <div className={s.row}>
      <TextField label={t("pron.phones")} placeholder="d a k a r a" value={text} onSubmit={() => { if (ready && !running) find(); }} testId="pron-input"
        onChange={(v) => {
          update({ ...draft, text: v, rules: v.trim().split(/\s+/u).filter((x) => x && x !== "-").map((x, i) => x === tokens[i] ? rules[i] ?? {} : {}) });
        }} />
      {!role && <TextField label={t("voices.character")} placeholder={t("voices.anyCharacter")} value={who} onChange={(who) => update({ ...draft, who })} />}
      <Segmented<SearchRank> wrap testId="pron-rank" label={t("voices.ranking")} value={rank} onChange={(selection) => update({ ...draft, selection })}
        size="sm" options={rankOptions(timed || pitched)} />
      <Button size="sm" variant="primary" isDisabled={!ready || running} onPress={() => void find()} data-testid="pron-find">{t("search.find")}</Button>
    </div>
    <small>{t("pron.hint")}</small>
    {rank === "target" && <small>{targetHint(timed, pitched)}</small>}
    {rank === "voiced" && <small>{t("pron.voicedHint")}</small>}
    {tokens.length > 0 && <Disclosure title={t("pron.rules")} testId="pron-rules">
      {tokens.map((token, i) => <div key={i} className={s.row}>
        <b className="num">{i+1} · {token}</b>
        {(["minMs","maxMs","targetMs","targetMidi","maxSpread"] as const).map((k) => <label key={k}>{t(`pron.${k}`)}
          <OptionalNumber testId={`pron-${k}-${i}`} min={k === "targetMs" ? 1 : 0} max={k === "targetMidi" ? 127 : undefined} width={72} label={t(`pron.${k}`)}
            value={rules[i]?.[k] ?? null} onChange={(v) => {
              const updated = [...rules];
              const next = { ...rules[i] };
              if (v == null) delete next[k]; else next[k] = v;
              updated[i] = next;
              update({ ...draft, rules: updated, selection: (k === "targetMs" || k === "targetMidi") && v != null ? "target" : draft.selection });
            }} />
        </label>)}
      </div>)}
    </Disclosure>}
  </>;
}

export function Pronunciation({ roleId, onSave }: Props) {
  const [draft, update] = useState(newPronunciationDraft);
  const [job, setJob] = useState<JobSummary>();
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [results, setResults] = useState<PronunciationPage>();
  const [searched, setSearched] = useState("");
  const running = busy || !!job && !job.finished_at;
  useCoreEvent("job.updated", (data) => {
    const next = data as JobSummary;
    if (next.id === job?.id && next.finished_at) setJob(next);
  });
  useEffect(() => {
    if (!job) return;
    let active = true;
    if (job.status === "succeeded") {
      setResults(undefined);
      void call("search.pronunciationResults", { jobId: job.id, offset: page * PAGE, limit: PAGE })
        .then((v) => { if (active) setResults(v); }, report);
    } else if (!job.finished_at) {
      void call("jobs.get", { id: job.id }).then((v) => { if (active && v.finished_at) setJob(v); }, report);
    }
    return () => { active = false; };
  }, [job, page]);
  const find = async () => {
    if (!draft.text.trim() || running) return;
    setBusy(true);
    setResults(undefined);
    setJob(undefined);
    setSearched(draft.text.trim());
    setPage(0);
    try {
      setJob(await call("search.pronunciation", { ...pronunciationQuery(draft), roleId }));
    } catch (err) { report(err); } finally { setBusy(false); }
  };
  return <div className={s.pron} data-testid="pronunciation">
    <PronunciationFields draft={draft} update={update} running={running} find={find} role />
    {running && <span>{t("search.running")}</span>}
    {running && job && <Button size="sm" onPress={() => void call("jobs.cancel", { id: job.id }).then(setJob, report)}>{t("search.cancel")}</Button>}
    {job?.error && <span className={s.err}>{errorText(job.error)}</span>}
    {job && results && <>
      <div className={s.row}>
        <strong>{searched}</strong>
        {t("pron.count", { n: results.count, total: results.coverage.included, missing: results.coverage.unavailable + results.coverage.changed })}
        {results.count > PAGE && <>
          <Button size="sm" isDisabled={!page} onPress={() => setPage(page - 1)}>{t("voices.prev")}</Button>
          {page + 1} / {Math.ceil(results.count / PAGE)}
          <Button size="sm" isDisabled={(page+1)*PAGE >= results.count} onPress={() => setPage(page+1)}>{t("voices.nextPage")}</Button>
        </>}
      </div>
      {results.rows.map(({ hits }) => {
        const first = hits[0]!;
        const list = hits.map((hit) => <PronunciationDetail key={job.id+hit.id} hit={hit} jobId={job.id} onSave={onSave} />);
        return <section key={first.id}><b data-user-data>{first.name}</b>{list}</section>;
      })}
    </>}
  </div>;
}

type DetailProps = { hit: PronunciationHit } & (
  | { jobId: string; onSave?: Props["onSave"]; fixed?: never }
  | { fixed: HitRefParams; index: number; onSelect: (i: number) => void; onSave?: never }
);

export function PronunciationDetail(props: DetailProps) {
  const { hit, onSave } = props;
  const [selected, setSelected] = useState(() => onSave && hit.cuts.filter((c) => c.kind === "sound").length === 1
    ? Math.max(0, hit.cuts.findIndex((c) => c.kind === "sound")) : 0);
  const index = props.fixed ? props.index : selected;
  const select = props.fixed ? props.onSelect : setSelected;
  const cut = hit.cuts[index]!;
  const resolve = async () => {
    if (!props.fixed) return call("search.pronunciationClip", { jobId: props.jobId, hitId: hit.id, cut: index });
    // Recheck the frozen binding before using any of its asset-local cuts.
    const { assetId } = await call("hits.resolve", props.fixed);
    return { assetId, start: cut.start, end: cut.end };
  };
  const play = () => void startAudition({ target: { kind: "voiceLibrary", id: hit.id + ":" + index }, name: hit.name }, async () => {
    const { assetId, start, end } = await resolve();
    return { assetId, start, end, loop: false };
  });
  const wav = async () => {
    const { assetId, start, end } = await resolve();
    return (await call("exports.range", { assetId, start, end, words: exportWords() })).path;
  };
  return <section className={s.pronHit} data-testid="pron-hit">
    <div className={s.row}>
      <span className="num">{t("pron.assetRange", { start: cut.start.toFixed(3), end: cut.end.toFixed(3) })}</span>
      <span data-user-data>{hit.speaker}</span>
      <Select label={t("pron.range")} testId="pron-cut" value={String(index)} onChange={(v) => select(Number(v))}
        options={hit.cuts.map((c, i) => ({ id: String(i), label: t(`pron.${c.kind}`) + (c.key ? " · " + (c.index+1) + " " + label(c.key) : "") }))} />
      <Button size="sm" onPress={play}>{t("voices.listen")}</Button>
      <span onPointerDown={(e) => beginDragOut(e, async () => [await wav()], true)}>
        <Button size="sm" onPress={() => void wav().then((file) => {
          useApp.getState().setLastExport([file]);
          return window.otto.files.reveal(file);
        }, report)}>{t("pron.drag")}</Button>
      </span>
      {onSave && cut.key && <Button size="sm" variant="primary" data-testid="pron-save" onPress={() => onSave(cut.key!, { jobId: props.jobId, hitId: hit.id, cut: index })}>{t("voices.retain")}</Button>}
    </div>
    <div className={s.row}>{hit.sounds.map((x, i) => <span key={i} className={s.pronPhone}>
      <b>{x.label}</b> {x.effectiveMs == null ? "—" : t("pron.effective", { ms: Math.round(x.effectiveMs) })} · {x.midi == null ? "—" : notes(x.midi)} · {x.spread == null ? "—" : Math.round(x.spread) + " ¢"}
      {x.voicedRun !== undefined && <small className={s.run}>{runDetails(x.voicedRun, x.start)}</small>}
    </span>)}</div>
    {hit.issues.length > 0 && <small>{hit.issues.map((issue) => t(`voices.transitionIssue.${issue}`)).join(" · ")}</small>}
  </section>;
}
