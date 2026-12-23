import { AudioButton } from "../../components/AudioButton";
import { audioFile } from "../../state/audition";
import { call } from "../../api/core";
import type { PronunciationCondition, PronunciationHit, HitRefParams } from "../../api/types";
import { Button } from "../../components/Button";
import { Disclosure, Segmented } from "../../components/Controls";
import { OptionalNumber, Select, TextField } from "../../components/Fields";
import { t } from "../../i18n";
import { startAudition } from "../../state/audition";
import { label, notes, rankOptions, runDetails, type SearchRank, targetHint } from "../../voices/voiceLibrary";
import s from "./Search.module.css";

export type PronunciationDraft = { text: string; who: string; selection: SearchRank; rules: PronunciationCondition[] };
export const newPronunciationDraft = (): PronunciationDraft => ({ text: "", who: "", selection: "duration", rules: [] });

export function pronunciationQuery({ text, who, selection, rules }: PronunciationDraft) {
  const target = rules.some((r) => r.targetMidi != null || r.targetMs != null);
  return { phones: text, conditions: rules, rank: selection === "target" && !target ? "duration" as const : selection,
    ...(who.trim() ? { character: "character:" + who.trim() } : {}) };
}

export function PronunciationFields({ draft, update, running, find }: {
  draft: PronunciationDraft; update: (draft: PronunciationDraft) => void; running: boolean; find: () => void;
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
      <TextField label={t("voices.character")} placeholder={t("voices.anyCharacter")} value={who} onChange={(who) => update({ ...draft, who })} />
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

export function PronunciationDetail({ hit, fixed, index, onSelect: select }: {
  hit: PronunciationHit; fixed: HitRefParams; index: number; onSelect: (i: number) => void;
}) {
  const cut = hit.cuts[index]!;
  const resolve = async () => {
    // Recheck the frozen binding before using any of its asset-local cuts.
    const { assetId } = await call("hits.resolve", fixed);
    return { assetId, sampleId: hit.sampleId, start: cut.start, end: cut.end };
  };
  const play = () => void startAudition({ target: { kind: "hit", ref: fixed, location: { page: "library", id: hit.sampleId, range: { a: cut.start, b: cut.end } } }, name: hit.name }, async () => {
    const { assetId, start, end } = await resolve();
    return { assetId, start, end, loop: false };
  });
  return <section className={s.pronHit} data-testid="pron-hit">
    <div className={s.row}>
      <span className="num">{t("pron.assetRange", { start: cut.start.toFixed(3), end: cut.end.toFixed(3) })}</span>
      <span data-user-data>{hit.speaker}</span>
      <Select label={t("pron.range")} testId="pron-cut" value={String(index)} onChange={(v) => select(Number(v))}
        options={hit.cuts.map((c, i) => ({ id: String(i), label: t(`pron.${c.kind}`) + (c.key ? " · " + (c.index+1) + " " + label(c.key) : "") }))} />
      <AudioButton file={audioFile(hit.name, resolve)} onPress={play}>{t("voices.listen")}</AudioButton>
    </div>
    <div className={s.row}>{hit.sounds.map((x, i) => <span key={i} className={s.pronPhone}>
      <b>{x.label}</b> {x.effectiveMs == null ? "—" : t("pron.effective", { ms: Math.round(x.effectiveMs) })} · {x.midi == null ? "—" : notes(x.midi)} · {x.spread == null ? "—" : Math.round(x.spread) + " ¢"}
      {x.voicedRun !== undefined && <small className={s.run}>{runDetails(x.voicedRun, x.start)}</small>}
    </span>)}</div>
    {hit.issues.length > 0 && <small>{hit.issues.map((issue) => t(`voices.transitionIssue.${issue}`)).join(" · ")}</small>}
  </section>;
}
