// DECISIONS §13. Use the conditions frozen with the result, never the current editor draft.
import type { PronunciationCondition, PronunciationHit, PronunciationMeasure, PronunciationParams } from "../../api/types";
import { t } from "../../i18n";
import { notes, runDetails } from "../../voices/voiceLibrary";
import s from "./Search.module.css";

// As in pronunciation.score, a literal ky can cover k + y or vice versa.
// C always consumes one measured phone. The zero-consonant marker has no rule.
const width = (phone: string) => /^[kgnhbpmr]y$/i.test(phone) ? 2 : 1;

function measurements(sounds: PronunciationMeasure[], query: PronunciationParams) {
  const tokens = query.phones.trim().split(/\s+/u).filter(x => x && x !== "-");
  const units = sounds.flatMap(x => Array<PronunciationMeasure>(width(x.label)).fill(x));
  let pos = 0;
  return tokens.map((token, index) => {
    const first = units[pos]!;
    pos += width(token === "C" ? first.label : token);
    const sound = units[pos - 1]!;
    const merged = sound !== first;
    const label = merged ? first.label + " " + sound.label : sound.label;
    const ms = merged ? (sound.end - first.start) * 1000 : sound.effectiveMs;
    const rule = query.conditions?.[index] ?? {};
    const priority = rule.targetMs != null || rule.targetMidi != null ? 2 : Object.keys(rule).length ? 1 : 0;
    return { index, label, sound, ms, rule, priority };
  });
}

function pitchName(midi: number) {
  const cents = Math.round((midi - Math.round(midi)) * 100);
  return notes(midi) + (cents ? ` ${cents > 0 ? "+" : ""}${cents}¢` : "");
}

function targetDetails(rule: PronunciationCondition, sound: PronunciationMeasure, effectiveMs: number | null) {
  const details: string[] = [];
  if (rule.targetMs != null) {
    const run = sound.voicedRun;
    const voiced = /^[aiueoAIUEON]$/.test(sound.label);
    const available = voiced ? (run ? (run.end - run.start) * 1000 : null) : effectiveMs;
    const ms = rule.targetMs;
    let change = "—";
    if (available != null && available > 0) {
      if (Math.abs(available - ms) < 1e-6) change = t("search.tip.equal");
      else if (voiced && available > ms) change = t("search.tip.spare", { ms: Math.round(available - ms) });
      else change = t(available < ms ? "search.tip.extend" : "search.tip.shorten", { ratio: +(ms / available).toPrecision(3) });
    }
    details.push(`${ms} ms · ${change}`);
  }
  if (rule.targetMidi != null) {
    const cents = sound.midi == null ? null : Math.round((rule.targetMidi - sound.midi) * 100);
    const change = cents == null ? "—" : !cents ? t("search.tip.equal")
      : t(cents > 0 ? "search.tip.raise" : "search.tip.lower", { cents: Math.abs(cents) });
    details.push(`${pitchName(rule.targetMidi)} · ${change}`);
  }
  return details;
}

export function PronunciationTip({ hit, query }: { hit: PronunciationHit; query: PronunciationParams }) {
  const rows = measurements(hit.sounds, query);
  const rank = query.rank ?? (query.conditions?.some(c => c.targetMs != null) ? "target" : "duration");
  const shown = rows.toSorted((a, b) => b.priority - a.priority).slice(0, 4).sort((a, b) => a.index - b.index);
  return <>
    {shown.map(({ index, label, sound, ms, rule, priority }) => {
      const run = runDetails(sound.voicedRun, sound.start);
      const pitch = sound.midi == null ? "—" : pitchName(sound.midi);
      const spread = t("search.tip.spread", { v: sound.spread == null ? "—" : Math.round(sound.spread) + "¢" });
      const duration = t("pron.effective", { ms: ms == null ? "—" : Math.round(ms) });
      const targets = targetDetails(rule, sound, ms);
      return <div key={index} className={s.tipPhone} data-priority={priority || undefined}>
        <b>{index + 1} · {label}</b>
        <div>
          {rank === "voiced" && run && <strong>{run}</strong>}
          <div>{rank === "stable" ? <strong>{spread}</strong> : duration} · {pitch} · {rank === "stable" ? duration : spread}</div>
          {rank !== "voiced" && run && <div className={s.tipSub}>{run}</div>}
          {targets.length > 0 && <div className={s.tipGoal}>{t("search.tip.goal")} {targets.join("  /  ")}</div>}
        </div>
      </div>;
    })}
    {rows.length > shown.length && <div className={s.tipSub}>{t("search.tip.more", { n: rows.length - shown.length })}</div>}
    {hit.issues.length > 0 && <div className={s.warnText}>{hit.issues.map(issue => t(`voices.transitionIssue.${issue}`)).join(" · ")}</div>}
  </>;
}
