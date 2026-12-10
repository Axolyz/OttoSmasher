import { useEffect, useRef, useState } from "react";
import { call, useCoreEvent, useGeneration } from "../api/core";
import type {
  JobSummary, VoiceLibraryCandidate, VoiceLibraryPresearchBands, VoiceLibraryPriority, VoiceLibraryRecommendation, VoiceLibraryRole,
} from "../api/types";
import { Button } from "../components/Button";
import { Disclosure } from "../components/Controls";
import { Select, TextArea } from "../components/Fields";
import { t } from "../i18n";
import { label, notes, report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

export type ReviewJump = {
  key: string;
  candidate?: VoiceLibraryCandidate;
  range?: { minMidi: number; maxMidi: number; targetMidi: number };
};

type Mode = VoiceLibraryPresearchBands["mode"];
const priorityLine = /^((?:[aiueo]>)?[A-Za-z]{1,12}(?:\.[A-Za-z]{1,12}){0,3})\s+(\d{1,3})$/u;
const PAGE = 8;

export function PresearchRecommendations({ role, color, mode, open, jump }: {
  role: VoiceLibraryRole; color: string; mode: Mode; open: boolean; jump: (value: ReviewJump) => void;
}) {
  const [plan, setPlan] = useState<VoiceLibraryRecommendation | null>(null);
  const [busy, setBusy] = useState(false);
  const [band, setBand] = useState("all");
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState("");
  const [priorities, setPriorities] = useState<VoiceLibraryPriority[]>([]);
  const [priorityError, setPriorityError] = useState(false);
  const [savedPriority, setSavedPriority] = useState(false);
  const cuts = useRef<number[] | undefined>(undefined);
  const next = useGeneration();
  const roleId = role.id;
  const page = `voiceLibrary.${roleId}.recommendations.${color}.${mode}`;
  const saved = role.presearchBands?.find((b) => b.color === color && b.mode === mode);
  const refresh = (recalculate = false) => {
    const current = next();
    setBusy(true);
    void call("voiceLibrary.recommend", {
      roleId, color, mode, priorities,
      ...(recalculate ? { recalculate: true } : cuts.current ? { cuts: cuts.current } : {}),
    }).then((value) => {
      if (!current()) return;
      cuts.current = value.bands.length ? value.cuts : undefined;
      setPlan(value);
      setBand((previous) => value.bands.some((b) => String(b.low) === previous) ? previous : "all");
    }, report).finally(() => { if (current()) setBusy(false); });
  };
  useEffect(() => {
    let mounted = true;
    void call("ui.get", { page }).then((state) => {
      if (!mounted || typeof state.priorities !== "string") return;
      setDraft(state.priorities);
      setPriorities(parsePriorities(state.priorities, mode) ?? []);
    }, report).finally(() => { if (mounted) setSavedPriority(true); });
    return () => { mounted = false; };
  }, [page, mode]);
  useEffect(() => {
    if (open && savedPriority) refresh();
  }, [open, savedPriority, priorities]); // eslint-disable-line react-hooks/exhaustive-deps
  useCoreEvent("voiceLibrary.changed", (value) => {
    if (open && savedPriority && (value as { id: string }).id === roleId) refresh();
  });
  useCoreEvent("job.updated", (data) => {
    const value = data as JobSummary;
    if (open && savedPriority && value.kind === "voiceLibrary.search" && value.affects.voiceLibrary?.includes(roleId)
      && value.status === "succeeded") refresh();
  });
  const apply = () => {
    if (!plan) return;
    setBusy(true);
    void call("voiceLibrary.updateRole", {
      id: roleId, version: role.version, presearchBands: { color, mode, cuts: plan.cuts },
    }).catch(report).finally(() => setBusy(false));
  };
  const savePriority = () => {
    const parsed = parsePriorities(draft, mode);
    setPriorityError(parsed === null);
    if (!parsed) return;
    setPriorities(parsed);
    setBand("all");
    setOffset(0);
    void call("ui.set", { page, key: "priorities", value: draft.trim() }).catch(report);
  };
  const applied = saved && saved.cuts.join() === plan?.cuts.join();
  const gaps = plan?.gaps.filter((row) => band === "all" || String(row.band) === band) ?? [];
  const start = Math.min(offset, Math.max(0, Math.floor((gaps.length - 1) / PAGE) * PAGE));

  return <div hidden={!open}><section className={s.panel} aria-label={t("voices.plan.title")} data-testid="voice-library-recommendations">
    <div className={s.actions}>
      <h3>{t("voices.plan.title")}</h3>
      <Button variant="flat" size="sm" isDisabled={busy || !plan?.bands.length} onPress={() => { setOffset(0); refresh(true); }}>{t("voices.plan.recalculate")}</Button>
      <Button size="sm" isDisabled={busy || !plan?.bands.length || !!applied || role.archived} onPress={apply} data-testid="voice-library-apply-bands">
        {t(applied ? "voices.plan.applied" : "voices.plan.apply")}
      </Button>
    </div>
    <small>{t("voices.plan.hint")}</small>
    {!plan && <small>{t("voices.plan.loading")}</small>}
    {plan && !plan.bands.length && <small>{t("voices.plan.empty")}</small>}
    {!!plan?.bands.length && <>
      <div className={s.bandList}>
        {plan.bands.map((item) => <div className={s.band} key={item.low}>
          <b className="num">{notes(item.start)}–{notes(item.end)}</b>
          <span>{t("voices.plan.summary", { reviewed: item.reviewed, reserved: item.reserved, missing: item.missing, total: item.total })}</span>
        </div>)}
      </div>
      {!!plan.cuts.length && <small>{t("voices.plan.cuts", { notes: plan.cuts.map(notes).join(" · ") })}</small>}
      <div className={s.actions}>
        <Select label={t("voices.plan.filter")} value={band} onChange={(value) => { setBand(value); setOffset(0); }} options={[
          { id: "all", label: t("voices.plan.allBands") },
          ...plan.bands.map((item) => ({ id: String(item.low), label: `${notes(item.start)}–${notes(item.end)}` })),
        ]} />
        <b className="num">{t("voices.plan.gaps", { n: gaps.length })}</b>
      </div>
      {gaps.slice(start, start + PAGE).map((row) => <div className={s.gap} key={`${row.key}:${row.target}:${row.band}:${row.priority}`} data-testid="voice-library-gap">
        <div>
          <b><span data-user-data>{label(row.key)}</span> · {notes(row.target)}</b>
          <div className={s.summary}>
            {row.priority && <span>{t("voices.plan.song")}</span>}
            <span>{t("voices.plan.counts", { reviewed: row.reviewed, strong: row.strong, available: row.available })}</span>
          </div>
        </div>
        {row.candidate && <Button variant="flat" size="sm" onPress={() => jump({ key: row.key, candidate: row.candidate ?? undefined })}>
          {t(row.outside ? "voices.plan.neighbor" : "voices.plan.review")}
        </Button>}
        <Button variant="flat" size="sm" onPress={() => jump({
          key: row.key, range: { minMidi: Math.max(0, row.low - 0.5), maxMidi: Math.min(127, row.high + 0.49), targetMidi: row.target },
        })}>{t("voices.plan.search")}</Button>
      </div>)}
      {gaps.length > PAGE && <div className={s.actions}>
        <Button variant="flat" size="sm" isDisabled={!start} onPress={() => setOffset(start - PAGE)}>{t("voices.prev")}</Button>
        <small className="num">{start / PAGE + 1} / {Math.ceil(gaps.length / PAGE)}</small>
        <Button variant="flat" size="sm" isDisabled={start + PAGE >= gaps.length} onPress={() => setOffset(start + PAGE)}>{t("voices.nextPage")}</Button>
      </div>}
    </>}
    <Disclosure title={t("voices.plan.song")} testId="voice-library-priorities">
      <div className={s.priority}>
        <small>{t("voices.plan.priorityHint", { example: mode === "transitions" ? "i>k.a 67" : "k.a 67" })}</small>
        <TextArea value={draft} onChange={(value) => { setDraft(value); setPriorityError(false); }}
          label={t("voices.plan.song")} testId="voice-library-priority-input" invalid={priorityError} />
        {priorityError && <small className={s.issue}>{t("voices.plan.priorityError")}</small>}
        <Button size="sm" isDisabled={busy || !savedPriority} onPress={savePriority}>{t("voices.plan.savePriority")}</Button>
      </div>
    </Disclosure>
  </section></div>;
}

function parsePriorities(text: string, mode: Mode): VoiceLibraryPriority[] | null {
  const rows = text.split("\n").map((row) => row.trim()).filter(Boolean);
  if (rows.length > 120) return null;
  const result: VoiceLibraryPriority[] = [];
  for (const row of rows) {
    const [, key, note] = row.match(priorityLine) ?? [];
    if (!key || !note || Number(note) > 127 || key.includes(">") !== (mode === "transitions")) return null;
    result.push({ key, midi: Number(note) });
  }
  return result;
}
