import type { ReactNode } from "react";
import type { VoiceLibraryEdit, VoiceRegion, VoiceRetainedParams } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Disclosure, Segmented } from "../components/Controls";
import { NumberField, Select } from "../components/Fields";
import { t } from "../i18n";
import { MARK_STEP, type marks } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

export type Usage = Pick<VoiceLibraryEdit, "whole" | "regions">;
export type UsageFilter = Pick<VoiceRetainedParams, "whole" | "use" | "vowel">;
type Cut = ReturnType<typeof marks>;
const uses = ["lead", "head", "vowel", "tail"] as const;
const assessments = ["unknown", "yes", "no"] as const;
const vowels = ["a", "i", "u", "e", "o"] as const;
const vowelOptions = vowels.map((id) => ({ id, label: id }));
const wholeOptions = () => assessments.map((id) => ({ id, label: t(`voices.whole.${id}`) }));

export function UsageFields({ value, change }: {
  value: UsageFilter; change: (p: UsageFilter) => void;
}) {
  const all = { id: "", label: t("voices.all") };
  return <div className={s.fields}>
    <label>{t("voices.usage")}<Select label={t("voices.usage")} value={value.use ?? ""}
      options={[all, { id: "whole", label: t("voices.use.whole") }, ...uses.map((id) => ({ id, label: t(`voices.use.${id}`) }))]}
      onChange={(id) => change({ ...value, use: (id || undefined) as UsageFilter["use"] })} /></label>
    <label>{t("voices.vowel")}<Select label={t("voices.vowel")} value={value.vowel ?? ""} options={[all, ...vowelOptions]}
      onChange={(id) => change({ ...value, vowel: (id || undefined) as UsageFilter["vowel"] })} /></label>
    <label>{t("voices.whole")}<Select label={t("voices.whole")} value={value.whole ?? ""} options={[all, ...wholeOptions()]}
      onChange={(id) => change({ ...value, whole: (id || undefined) as UsageFilter["whole"] })} /></label>
  </div>;
}

export function fitsRegion(r: VoiceRegion, v: Cut) {
  return r.start >= 0 && r.start < r.end && (r.use === "lead" ? r.end <= v.onset
    : r.start >= v.start && r.end <= v.end && (r.use !== "head" || (r.start <= v.onset && r.end > v.onset)));
}

export function VoiceRegions({ drag, usage, cut, duration, active, select, change, play, cell, invalid }: {
  drag: ReactNode; usage: Usage; cut: Cut; duration: number; active?: VoiceRegion; select: (id?: string) => void;
  change: (p: Usage) => void; play: (r: VoiceRegion, context: boolean) => void; cell: string; invalid: string[];
}) {
  const regions = usage.regions ?? [];
  const add = (use: VoiceRegion["use"]) => {
    const { start, onset, end, fixed } = cut;
    const target = vowels.find((v) => cell.endsWith(v));
    const region: VoiceRegion = { id: crypto.randomUUID(), use, start, end };
    if (use === "lead") {
      region.end = start > 0 ? start : onset;
      region.start = Math.max(0, region.end - (end - start));
      region.vowel = vowels.find((v) => cell.startsWith(v + ">"));
    } else if (use === "vowel") {
      region.vowel = target;
      region.start = onset;
    } else if (use === "tail") region.start = fixed;
    change({ regions: [...regions, region] });
    select(region.id);
  };
  return <Disclosure title={t("voices.regionEditor", { n: regions.length })} testId="voice-regions"
    onExpandedChange={(open) => { if (!open) select(); }}>
    <div className={s.detail}>
      <div className={s.actions}>
        <b>{t("voices.whole")}</b>
        <Segmented value={usage.whole ?? "unknown"} label={t("voices.whole")} options={wholeOptions()}
          onChange={(whole) => change({ whole })} wrap />
      </div>
      <small>{t("voices.regionHelp")}</small>
      <div className={s.actions}>
        {uses.map((use) => <Button key={use} size="sm" data-testid={`voice-add-${use}`} isDisabled={use === "lead" && !cut.onset}
          onPress={() => add(use)}>+ {t(`voices.use.${use}`)}</Button>)}
      </div>
      {!!regions.length && <Segmented label={t("voices.usage")} wrap value={active?.id ?? ""}
        options={[{ id: "", label: t("voices.use.whole") }, ...regions.map((r) => ({
          id: r.id, label: `${invalid.includes(r.id) ? "⚠ " : ""}${t(`voices.use.${r.use}`)} ${r.vowel ?? ""} · ${r.start.toFixed(3)}–${r.end.toFixed(3)}`,
        }))]} onChange={select} />}
      {active && <>
        <div className={s.fields} data-testid="voice-region-fields">
          {(active.use === "lead" || active.use === "vowel") && <label>{t("voices.vowel")}
            <Select label={t("voices.vowel")} value={active.vowel ?? ""} options={[{ id: "", label: t("voices.chooseVowel") }, ...vowelOptions]}
              onChange={(v) => change({ regions: regions.map((r) => r === active ? { ...r, vowel: (v || undefined) as VoiceRegion["vowel"] } : r) })} /></label>}
          {(["start", "end"] as const).map((k) => <label key={k}>{t(`voices.region.${k}`)}
            <NumberField value={active[k]} minValue={0} maxValue={duration} step={MARK_STEP} label={t(`voices.region.${k}`)}
              onChange={(n) => change({ regions: regions.map((r) => r === active ? { ...r, [k]: n } : r) })} /></label>)}
        </div>
        {active.use === "head" && <small>{t("voices.headHelp")}</small>}
        <div className={s.actions}>
          <Button size="sm" isDisabled={active.end <= active.start} onPress={() => play(active, false)}>{t("voices.listenRegion")}</Button>
          {drag}
          <Button size="sm" isDisabled={active.end <= active.start} onPress={() => play(active, true)}>{t("voices.listenContext")}</Button>
          <Button size="sm" variant="flat" onPress={() => {
            change({ regions: regions.filter((r) => r !== active) });
            select();
          }}>{t("voices.clearRegion")}</Button>
        </div>
      </>}
      {active && (active.use === "lead" || active.use === "vowel") && !active.vowel && <Callout tone="warn">{t("voices.chooseVowel")}</Callout>}
    </div>
  </Disclosure>;
}
