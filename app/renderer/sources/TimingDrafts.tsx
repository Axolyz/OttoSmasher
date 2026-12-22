import { AudioButton, type AudioFile } from "../components/AudioButton";
import { useEffect, useState } from "react";
import { call, CoreFailure } from "../api/core";
import type { SubtitleDraft, SubtitleQualityRow, SubtitleTimingPreview } from "../api/types";
import { Button } from "../components/Button";
import { TimeField } from "../components/Fields";
import { DialogBox } from "../components/Overlay";
import { clock } from "../format";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import { evidence } from "./timingEvidence";
import s from "./Sources.module.css";

// 仅当前窗口内保留，每集独立。切换选中句、筛选或关闭质检都不会隐式提交。
const pending = new Map<string, SubtitleDraft[]>();
type Row = SubtitleQualityRow;
type Bound = "start" | "end";

function suggestion(r: Row): SubtitleDraft | undefined {
  if (!r.token || (r.head.suggestedAt == null && r.tail.suggestedAt == null)) return;
  return { id: r.id, version: r.version, token: r.token,
    start: r.head.suggestedAt ?? r.start, end: r.tail.suggestedAt ?? r.end };
}
function stale(d: SubtitleDraft, r?: Row) {
  return !r || d.version !== r.version || d.token !== r.token;
}
const message = (e: unknown) => e instanceof CoreFailure ? errorText(e.wire) : String(e);
const interval = (r: { start: number; end: number }) => clock(r.start) + " – " + clock(r.end);

export function useTimingDrafts(sourceId: string, row: Row | undefined, rows: Row[], duration: number) {
  const [drafts, setDrafts] = useState(() => pending.get(sourceId) ?? []);
  const [review, setReview] = useState<SubtitleDraft[]>([]);
  useEffect(() => {
    if (drafts.length) pending.set(sourceId, drafts);
    else pending.delete(sourceId);
  }, [drafts, sourceId]);
  const byId = new Map(drafts.map((d) => [d.id, d]));
  const draft = row && byId.get(row.id);
  const conflict = draft && stale(draft, row);
  const current = draft ?? row;
  const proposed = row && suggestion(row);
  const available = rows.filter((r) => !byId.has(r.id)).flatMap((r) => suggestion(r) ?? []);
  const drop = (ids: Set<string>) => {
    setDrafts((list) => list.filter((d) => !ids.has(d.id)));
    setReview([]);
  };
  function adjust(field: Bound, value: number) {
    if (!row?.token || conflict || !current || !Number.isFinite(value)) return false;
    const d = { id: row.id, version: row.version, token: row.token,
      start: current.start, end: current.end, [field]: value };
    if (d.start < 0 || d.end > duration || d.start >= d.end || d.end - d.start > 120) return false;
    if (row.start === d.start && row.end === d.end) drop(new Set([row.id]));
    else setDrafts((list) => [...list.filter((x) => x.id !== d.id), d]);
    return true;
  }
  function nudge(field: Bound, ms: number) {
    if (current) adjust(field, Math.round((current[field] + ms / 1000) * 1e6) / 1e6);
  }
  function proposeAll() {
    setDrafts((list) => [...list, ...available]);
  }
  return { drafts, draft, byId, conflict, current, proposed, available, proposeAll, adjust, nudge, drop, review, setReview };
}

type Timing = ReturnType<typeof useTimingDrafts>;

export function TimingEditor({ timing, row, ready, play, file }: {
  file: (a: number, b: number) => AudioFile;
  timing: Timing; row?: Row; ready: boolean; play: (a: number, b: number) => void;
}) {
  const { draft, current, proposed, conflict, nudge, adjust, setReview, drop } = timing;
  const disabled = !row?.token || !!conflict;
  return <div className={s.timing} data-testid="qc-timing">
    {(["start", "end"] as const).map((field) => {
      const label = t(field === "start" ? "qc.head" : "qc.tail");
      const next = proposed?.[field];
      const changed = current?.[field] !== row?.[field];
      const delta = next != null && row ? Math.round((next - row[field]) * 1000) : 0;
      return <div className={s.qualityBar} key={field}>
        <span className={changed ? s.keep : undefined}>{label}</span>
        <Button size="sm" variant="flat" isDisabled={disabled} title={t("qc.earlier", { label })} onPress={() => nudge(field, -10)} data-testid={`qc-${field}-minus`}>−</Button>
        <TimeField key={row?.id} label={label} value={current?.[field] ?? null} isDisabled={disabled}
          testId={`qc-${field}`} onCommit={(v) => adjust(field, v)} />
        <Button size="sm" variant="flat" isDisabled={disabled} title={t("qc.later", { label })} onPress={() => nudge(field, 10)} data-testid={`qc-${field}-plus`}>+</Button>
        {next != null && row && next !== row[field] &&
          <Button size="sm" variant="secondary" title={t("qc.suggest", { time: clock(next) })}
            isDisabled={disabled || next === current?.[field]} onPress={() => adjust(field, next)}
            data-testid={`qc-${field}-suggest`}>{t("qc.shift", { ms: delta > 0 ? "+" + delta : delta })}</Button>}
      </div>;
    })}
    {conflict && <span className={s.warn}>{t("qc.stale")}</span>}
    <div className={s.qualityBar}>
      <AudioButton file={file(row?.start ?? 0, row?.end ?? 0)} size="sm" isDisabled={!ready || !row} onPress={() => row && play(row.start, row.end)} data-testid="qc-original">{t("qc.original")}</AudioButton>
      <AudioButton file={file(draft?.start ?? 0, draft?.end ?? 0)} size="sm" isDisabled={!ready || !draft || !!conflict} onPress={() => draft && play(draft.start, draft.end)} data-testid="qc-draft">{t("qc.draft")}</AudioButton>
      <Button size="sm" variant="flat" isDisabled={!draft} onPress={() => draft && drop(new Set([draft.id]))} data-testid="qc-reset">{t("qc.reset")}</Button>
      <Button size="sm" variant="primary" isDisabled={!draft || !!conflict} onPress={() => draft && setReview([draft])} data-testid="qc-one">{t("qc.one")}</Button>
    </div>
  </div>;
}

export function TimingReview({ timing, sourceId, rows, reload }: {
  timing: Timing; sourceId: string; rows: Row[]; reload: () => void;
}) {
  const { review, setReview, drop } = timing;
  const [plan, setPlan] = useState<SubtitleTimingPreview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useApp((st) => st.toast);
  const original = new Map(rows.map((r) => [r.id, r]));
  const expired = review.filter((d) => stale(d, original.get(d.id)));
  useEffect(() => {
    let live = true;
    void call("subtitleQuality.preview", { sourceId, drafts: review }).then(
      (p) => live && setPlan(p), (e) => live && setError(message(e)));
    return () => { live = false; };
  }, [sourceId, review]);
  async function apply() {
    if (!plan || busy) return;
    setBusy(true);
    try {
      const { editId } = await call("subtitleQuality.apply", { sourceId, drafts: review, previewToken: plan.previewToken });
      drop(new Set(review.map((d) => d.id)));
      reload();
      toast({ text: t("qc.applied", { n: review.length }), action: { label: t("common.undo"), run: () => {
        void call("edits.undoOne", { editId }).catch((e) => toast({ text: message(e), tone: "error" }));
      } } });
    } catch (e) {
      setError(message(e));
      reload();
      setBusy(false);
    }
  }
  const close = () => { if (!busy) setReview([]); };
  const impacts = new Map(plan?.changes.flatMap((c) => (c.alignmentImpacts ?? []).map((a) => [a.unitId, a] as const)));
  const changes = new Map(plan?.changes.map((c) => [c.id, c]));
  const changed = new Set(review.map((d) => d.id));
  const conflicts = new Set(plan?.newOverlaps.flat());
  return <DialogBox isOpen onClose={close} title={t("qc.preview", { n: review.length })} width={630} testId="qc-review"
    footer={<>
      {expired.length > 0 && <Button variant="flat" isDisabled={busy} onPress={() => drop(new Set(expired.map((d) => d.id)))}>{t("qc.dropExpired", { n: expired.length })}</Button>}
      <Button variant="flat" isDisabled={busy} onPress={close}>{t("common.cancel")}</Button>
      <Button variant="primary" isDisabled={!plan || !!error || expired.length > 0 || busy} onPress={() => void apply()} data-testid="qc-apply">{t("qc.apply", { n: review.length })}</Button>
    </>}>
    {error ? <span className={s.warn} role="alert">{error}</span> : !plan ? t("common.loading") : null}
    {expired.length > 0 && <span className={s.warn}>{t("qc.stale")}</span>}
    {plan && <>
      <div>{t("qc.impact", { n: impacts.size, manual: [...impacts.values()].filter((a) => a.manual).length, neighbours: plan.affected.length - review.length })}</div>
      {!!plan.newOverlaps.length && <div className={s.warn} data-testid="qc-overlaps">{t("qc.overlaps", { n: plan.newOverlaps.length })}</div>}
      {plan.affected.map((after) => {
        const before = original.get(after.id);
        const change = changes.get(after.id);
        const manual = change?.alignmentImpacts?.some((a) => a.manual);
        const check = change?.alignmentImpacts?.some((a) => a.review === "timing" || a.review === "linked");
        return <div className={s.reviewLine} key={after.id}>
          <div><span className={s.warn}>{conflicts.has(after.id) && t("qc.overlapping")} {manual && t("qc.manual")} {check && t("qc.checkPhones")}</span> <span data-user-data="">{after.text}</span></div>
          <div className="num">{before && interval(before)} {changed.has(after.id) ? "→ " + interval(after) : t("qc.neighbour")}</div>
          <div className={after.rank > 0 ? s.warn : s.muted}>
            {t("qc.head")} · {evidence(after.head)} / {" "}
            {t("qc.tail")} · {evidence(after.tail)}
          </div>
        </div>;
      })}
    </>}
  </DialogBox>;
}
