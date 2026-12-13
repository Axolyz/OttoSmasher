import { useEffect, useState } from "react";
import { call } from "../api/core";
import type { VoiceLibraryEntry, VoiceLibraryTake, VoiceLibraryFilter } from "../api/types";
import { Button } from "../components/Button";
import { Checkbox, Disclosure } from "../components/Controls";
import { OptionalNumber } from "../components/Fields";
import { t, errorText } from "../i18n";
import { useApp } from "../state/store";
import { CandidateFilterFields } from "./CandidateFilters";
import { playVoice } from "./VoiceRecordingWave";
import { notes, report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

export function VoiceHandoff({ roleId, entry }: { roleId: string; entry: VoiceLibraryEntry }) {
  const key = entry.key;
  const [filter, setFilter] = useState<VoiceLibraryFilter>({});
  const [pitch, setPitch] = useState<number | null>(null);
  const [rows, setRows] = useState<VoiceLibraryTake[]>(entry.takes);
  const [picked, pick] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const toast = useApp((st) => st.toast);
  const multi = window.otto.app.platform === "darwin";
  useEffect(() => {
    let active = true;
    pick({});
    setRows([]);
    void call("voiceLibrary.retained", { roleId, key, filter, ...(pitch == null ? {} : { targetMidi: pitch }) })
      .then((items) => { if (active) setRows(items); }, report);
    return () => { active = false; };
  }, [roleId, key, filter, pitch]);
  const selected = rows.filter((row) => row.id in picked);
  const copy = async () => {
    setBusy(true);
    try {
      const takes = selected.map((r) => ({ takeId: r.id, revision: r.revision, adjustMs: picked[r.id] ?? 0 }));
      const result = await window.otto.reaper.copyVoice({ roleId, key, version: entry.version, takes });
      if (result.ok) toast({ text: t("voices.snap", { n: result.r.count }) });
      else toast({ text: errorText(result.e), tone: "error" });
    } catch (e) { report(e); } finally { setBusy(false); }
  };
  return <Disclosure title={t("voices.transfer")} testId="voice-transfer">
    <div className={s.detail}>
      <small>{t("voices.snapHint")} {!multi && t("voices.singleOnly")}</small>
      <Disclosure title={t("voices.retainedFilter")}>
        <CandidateFilterFields value={filter} change={setFilter} kind={key.includes(">") ? "transitions" : "pronunciations"} saved />
        <label>{t("voices.sortPitch")}<OptionalNumber value={pitch} label={t("voices.sortPitch")} onChange={setPitch} min={0} max={127} /></label>
      </Disclosure>
      {!rows.length && <small>{t("voices.noMatch")}</small>}
      {rows.map((r, i) => {
        const raw = r.raw;
        const title = [String(i+1), raw?.name ?? t("voices.assembled"), raw && Math.round(raw.effectiveMs) + " ms",
          raw?.midi != null && notes(raw.midi), r.stale && t("voices.stale")].filter(Boolean).join(" · ");
        return <div className={s.actions} key={r.id}>
          <Checkbox label={title} testId="voice-pick" isDisabled={r.stale || busy} isSelected={r.id in picked}
            onChange={(on) => { const next = multi ? { ...picked } : {}; if (on) next[r.id] = 0; else delete next[r.id]; pick(next); }}>
            <span data-user-data>{title}</span>
          </Checkbox>
          <Button size="sm" variant="flat" onPress={() => void playVoice({ roleId, key, takeId: r.id }, r.id, title)}>{t("voices.listen")}</Button>
          {r.id in picked && <label>{t("voices.adjust")}<OptionalNumber label={t("voices.adjust")} value={picked[r.id] ?? 0}
            onChange={(n) => pick({ ...picked, [r.id]: n ?? 0 })} /></label>}
        </div>;
      })}
      <Button variant="primary" isDisabled={!selected.length || busy} onPress={() => void copy()} data-testid="voice-copy">{t("voices.copy", { n: selected.length })}</Button>
    </div>
  </Disclosure>;
}
