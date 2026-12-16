import { useEffect, useState } from "react";
import { call } from "../api/core";
import type { VoiceLibraryEntry, VoiceLibraryTake, VoiceAcousticFilter } from "../api/types";
import { Button } from "../components/Button";
import { Checkbox, Disclosure, Segmented } from "../components/Controls";
import { OptionalNumber } from "../components/Fields";
import { t, errorText } from "../i18n";
import { useApp } from "../state/store";
import { CandidateFilterFields } from "./CandidateFilters";
import { UsageFields, type UsageFilter } from "./VoiceRegions";
import { defined, report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

export function useHandoff(roleId: string, key: string, entry: VoiceLibraryEntry | null) {
  const [filter, setFilter] = useState<VoiceAcousticFilter>({});
  const [usage, setUsage] = useState<UsageFilter>({});
  const [pitch, setPitch] = useState<number | null>(null);
  const [kind, setKind] = useState<"all" | "raw" | "assembled">("all");
  const [matches, setMatches] = useState<VoiceLibraryTake[]>([]);
  const filtered = Object.values(usage).some(Boolean) || !!Object.keys(filter).length || pitch != null;
  const rows = (filtered ? matches : entry?.takes ?? []).filter((r) => kind === "all" || kind === r.kind);
  const [picked, pick] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const toast = useApp((st) => st.toast);
  const multi = window.otto.app.platform === "darwin";
  useEffect(() => {
    let active = true;
    pick({});
    setMatches([]);
    if (!filtered) return;
    void call("voiceLibrary.retained", { roleId, key, filter, ...defined(usage), ...(pitch == null ? {} : { targetMidi: pitch }) })
      .then((items) => { if (active) setMatches(items); }, report);
    return () => { active = false; };
  }, [roleId, key, filter, usage, pitch, filtered, entry?.version]);
  const selected = rows.filter((row) => row.id in picked);
  const copy = async () => {
    if (!entry) return;
    setBusy(true);
    try {
      const takes = selected.map((r) => ({ takeId: r.id, revision: r.revision, adjustMs: picked[r.id] ?? 0 }));
      const result = await window.otto.reaper.copyVoice({ roleId, key, version: entry.version, takes });
      if (result.ok) toast({ text: t("voices.snap", { n: result.r.count }) });
      else toast({ text: errorText(result.e), tone: "error" });
    } catch (e) { report(e); } finally { setBusy(false); }
  };
  const controls = <Disclosure title={t("voices.retainedFilter")}>
    <Segmented<typeof kind> value={kind} onChange={(value) => { setKind(value); pick({}); }} label={t("voices.retained")} options={[
      { id: "all", label: t("voices.all") }, { id: "raw", label: t("voices.raw") }, { id: "assembled", label: t("voices.assembled") },
    ]} />
    <UsageFields value={usage} change={setUsage} />
    <CandidateFilterFields value={filter} change={setFilter} cell={key} />
    <label className={s.actions}>{t("voices.sortPitch")}<OptionalNumber value={pitch} label={t("voices.sortPitch")} onChange={setPitch} min={0} max={127} /></label>
  </Disclosure>;
  const checkbox = (r: VoiceLibraryTake, index: number) =>
    <Checkbox label={`${index + 1} · ${r.raw?.name ?? t("voices.assembled")}`} testId="voice-pick" isDisabled={r.stale || busy}
      isSelected={r.id in picked} onChange={(on) => {
        const next = multi ? { ...picked } : {};
        if (on) next[r.id] = 0;
        else delete next[r.id];
        pick(next);
      }} />;
  const adjustment = (r: VoiceLibraryTake) => r.id in picked && <label className={s.adjust}>
    {t("voices.adjust")}<OptionalNumber label={t("voices.adjust")} value={picked[r.id] ?? 0} width={76}
      onChange={(n) => pick({ ...picked, [r.id]: n ?? 0 })} />
  </label>;
  const footer = <div className={s.detail} data-testid="voice-transfer">
    <div className={s.actions}>
      <strong>{t("voices.transfer")}</strong>
      <Button size="sm" variant="primary" isDisabled={!selected.length || busy} onPress={() => void copy()} data-testid="voice-copy">{t("voices.copy", { n: selected.length })}</Button>
    </div>
    <small>{t("voices.snapHint")} {!multi && t("voices.singleOnly")}</small>
  </div>;
  return { rows, controls, checkbox, adjustment, footer };
}
