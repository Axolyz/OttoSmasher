import { Play, Repeat2 } from "lucide-react";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { call } from "../api/core";
import type { VoiceLibraryAudition, VoiceLibraryRaw, VoiceLibraryTake, VoiceRegion } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Disclosure } from "../components/Controls";
import { NumberField } from "../components/Fields";
import { WaveCard, WaveTitle } from "../components/WaveCard";
import { t } from "../i18n";
import { Timeline, type Curve, type Layer, type TimelineHandle } from "../sources/Timeline";
import { auditionPosition, startAudition, stopAudition, useAudition } from "../state/audition";
import { useApp } from "../state/store";
import { defined, MARK_NAMES, MARK_STEP, marks, report, runDetails, useDraft } from "./voiceLibrary";
import { exportVoice, prepareVoice, useVoiceDrag, VoiceDrag } from "./VoiceDrag";
import { fitsRegion, VoiceRegions, type Usage } from "./VoiceRegions";
import s from "./VoiceLibrary.module.css";

export async function playVoice(p: VoiceLibraryAudition, id: string, name: string) {
  const target = { kind: "voiceLibrary" as const, id };
  await startAudition({ target, name }, async () => {
    const result = await call("voiceLibrary.audition", p);
    if (result.audio) return { ...result.audio, loop: p.mode === "loop" || p.mode === "seam" };
    return { ...result.render!, plan: null, bpm: null, originalSpeed: true, loop: p.mode === "loop" || p.mode === "seam" };
  });
  const active = useAudition.getState().current?.request.target;
  return active === target;
}

function float32(bytes: Uint8Array) {
  return new Float32Array(Uint8Array.from(bytes).buffer);
}

export type WaveActions = { play: (mode: "cut" | "context") => void; save: () => void };

export function RecordingWave({ take, secondary, controls, preview, raw, request, draftKey, revision, action, disabled, save }: {
  controls?: Ref<WaveActions>;
  take?: VoiceLibraryTake | null;
  secondary?: ReactNode;
  preview?: { mode: "cut" | "context" };
  raw: VoiceLibraryRaw;
  request: VoiceLibraryAudition;
  draftKey: string;
  revision: string;
  action: string;
  disabled: boolean;
  save: (values: ReturnType<typeof marks>, usage: Usage) => Promise<boolean>;
}) {
  const initial = defined({ ...marks(raw), regions: take?.regions, whole: take?.whole });
  const draft = useDraft<ReturnType<typeof marks> & Usage>(draftKey, revision, initial);
  const usage = defined({ regions: draft.value.regions ?? take?.regions, whole: draft.value.whole ?? take?.whole });
  const [margin, extend] = useState(0.6);
  const [activeId, select] = useState<string>();
  const active = usage.regions?.find((r) => r.id === activeId);
  const change = (patch: Usage) => draft.save({ ...draft.value, ...usage, ...patch });
  const move = (patch: Partial<VoiceRegion>) => change({ regions: usage.regions?.map((r) => r === active ? { ...r, ...patch } : r) });
  const v = marks(raw, draft.value);
  const { start, onset, end } = v;
  const drags = useVoiceDrag();
  const edited = MARK_NAMES.some((key) => v[key] !== raw[key]);
  const invalid = (usage.regions ?? []).filter((r) => !fitsRegion(r, v) ||
    ((r.use === "lead" || r.use === "vowel") && !r.vowel) ||
    (take?.regions?.some((old) => old.id === r.id && old.start === r.start && old.end === r.end)
      && !take.regionMarks?.[r.id] && start === raw.start && end === raw.end && onset === raw.onset));
  const blocked = invalid.some((r) => !take?.regions?.some((old) => old.id === r.id && old.start === r.start &&
    old.end === r.end && old.use === r.use && old.vowel === r.vowel));
  const [media, setMedia] = useState<{ duration: number; curve: Curve | null; layer: Layer | null } | null>(null);
  const [spectrum, setSpectrum] = useState<"log" | "linear" | "mel" | null>(null);
  const [cursor, setCursor] = useState(raw.start);
  const wave = useRef<TimelineHandle>(null);
  const playing = useAudition((st) => st.current?.request.target.kind === "voiceLibrary" && st.current.request.target.id === raw.id);
  useEffect(() => {
    let active = true;
    void call("assets.get", { id: raw.assetId }).then(async (asset) => {
      const near = { assetId: asset.id, start: Math.max(0, raw.start - 0.6), end: Math.min(asset.duration, raw.end + 0.6) };
      const [f0, alignment] = await Promise.allSettled([call("measure.f0", near), call("speech.forAsset", near)]);
      if (!active) return;
      let curve = null;
      if (f0.status === "fulfilled" && f0.value.measured) {
        const values = float32(f0.value.f0);
        const confidence = float32(f0.value.confidence);
        values.forEach((_, i) => { if ((confidence[i] ?? 0) < 0.5) values[i] = NaN; });
        curve = { t0: f0.value.t0, step: f0.value.step, values };
      }
      const layer: Layer | null = alignment.status === "fulfilled" ? {
        id: "phones", label: t("voices.phones"),
        bands: alignment.value.flatMap((unit) => unit.phones.map((phone) => ({
          a: phone.start, b: phone.end, label: phone.label,
          tone: /^[aiueoN]$/i.test(phone.label) ? "vowel" : /^(pau|sil|sp)$/i.test(phone.label) ? "pause" : "consonant",
        }))),
      } : null;
      setMedia({ duration: asset.duration, curve, layer });
    }, report);
    return () => {
      active = false;
      const target = useAudition.getState().current?.request.target;
      if (target?.kind === "voiceLibrary" && target.id === raw.id) stopAudition();
    };
  }, [raw.id, raw.assetId, raw.start, raw.end]);

  const duration = media?.duration ?? raw.end;
  // A moving cut must not rescale the viewport during a drag.
  const savedRegion = take?.regions?.find((r) => r.id === activeId);
  const boundsStart = Math.min(raw.start, savedRegion?.start ?? raw.start);
  const boundsEnd = Math.max(raw.end, savedRegion?.end ?? raw.end);
  const bound: [number, number] = [Math.max(0, boundsStart - margin), Math.min(duration, boundsEnd + margin)];
  const marker = (key: keyof typeof v, time: number) => {
    const a = key === "start" ? Math.max(0, Math.min(time, end - MARK_STEP)) : start;
    const b = key === "end" ? Math.min(duration, Math.max(start + MARK_STEP, time)) : end;
    draft.save({ ...marks(v, { [key]: time, start: a, end: b }), ...usage });
  };
  const clip = draft.ready && !take?.stale ? { ...request, marks: v } : null;
  useImperativeHandle(drags.editor, () => ({
    id: take?.id ?? raw.id, key: request.key, revision: request.revision, jobId: request.candidate?.jobId, recording: clip,
  }));
  const rangeClip = active && clip && !invalid.includes(active)
    ? { ...request, marks: { start: active.start, onset: active.start, fixed: active.start, end: active.end } } : null;
  const play = (mode: VoiceLibraryAudition["mode"]) => void playVoice({ ...request, mode, marks: v }, raw.id, raw.name);
  const commit = () => {
    if (!disabled && !blocked && draft.ready && media) void save(v, usage).then((ok) => { if (ok) draft.clear(); });
  };
  useImperativeHandle(controls, () => ({ play, save: commit }));
  // Audition the restored cut, including unsaved changes, even on fast navigation.
  const played = useRef<typeof preview>(undefined);
  useEffect(() => {
    if (preview && preview !== played.current && draft.ready) {
      played.current = preview;
      play(preview.mode);
    }
  }, [preview, draft.ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = onset === raw.onset && end === raw.end ? raw.voicedRun : undefined;
  const lanes = useMemo(() => {
    const rows: Layer[] = media?.layer?.bands.length ? [media.layer] : [];
    if (run) rows.push({ id: "voiced", label: t("voices.voicedLane"), bands: [{
      a: run.start, b: run.end, label: t("voices.voicedLength", { ms: Math.round((run.end - run.start) * 1000) }), tone: "seg", strong: true,
    }] });
    return rows;
  }, [media, run]);
  return <WaveCard testId="voice-library-wave" title={<span className={s.waveName}>
      <WaveTitle><span data-user-data>{raw.name}</span></WaveTitle>
      <VoiceDrag grip="title" testId="voice-cut-drag" draft={edited} prepare={prepareVoice(clip)} />
    </span>}
    headExtra={active && <Button size="sm" onPress={() => {
      extend(margin + 0.6);
      requestAnimationFrame(() => wave.current?.fit());
    }}>{t("voices.expandRegion")}</Button>}
    fitLabel={t("voices.fit")} onFit={() => wave.current?.fit()} onZoomSel={() => wave.current?.zoomTo(active?.start ?? v.start, active?.end ?? v.end)} zoomSelDisabled={!media}
    spectrum={spectrum} onSpectrum={setSpectrum} spectrumTestId="voice-library-spectrum"
    timeline={<Timeline ref={wave} plotHeight={220} lanes={lanes} overlayLabelsInLane assetId={raw.assetId} assetDuration={duration} duration={duration} bounds={bound}
      playhead={() => {
        const pos = auditionPosition();
        const detail = useAudition.getState().current?.details?.assetStart;
        return playing && pos != null && detail != null ? pos + detail : cursor;
      }} playing={playing} selection={{ a: active?.start ?? v.start, b: active?.end ?? v.end }}
      onDragOut={active ? () => exportVoice(rangeClip, active) : () => exportVoice(clip)}
      curve={media?.curve} overlay={media?.layer} spectrum={spectrum} onSeek={setCursor} onPlayFrom={() => play("cut")}
      onSelection={(range) => {
        if (active && range) {
          move({ start: range.a, end: range.b });
          return;
        }
        // Dragging left from the beat line can round its x coordinate just past the beat.
        const margin = Math.max(MARK_STEP, wave.current?.secondsPerPixel() ?? 0);
        if (range && range.a <= onset && range.b >= onset + margin) draft.save({ ...marks(v, { start: range.a, end: range.b }), ...usage });
      }}
      markers={active ? (["start", "end"] as const).map((id) => ({
        id, time: active[id], label: t(`voices.region.${id}`), selectionEdge: true,
      })) : MARK_NAMES.map((id) => ({ id, time: v[id], label: t(`voices.mark.${id}`), selectionEdge: id === "start" || id === "end" }))}
      onMoveMarker={(id, time) => active ? move(id === "start"
        ? { start: Math.max(0, Math.min(time, active.end - MARK_STEP)) }
        : { end: Math.min(duration, Math.max(time, active.start + MARK_STEP)) }) : marker(id as keyof typeof v, time)} />}
    play={<>
      <Button size="sm" icon={<Play />} onPress={() => playing ? stopAudition() : play("cut")}>{t(playing ? "voices.stop" : "voices.listen")}</Button>
      <Button size="sm" onPress={() => play("context")}>{t("voices.context")}</Button>
      <Button size="sm" icon={<Repeat2 />} onPress={() => play("loop")}>{t("voices.loopOnset")}</Button>
      {raw.transition?.consonantStart != null && <Button size="sm" onPress={() => play("seam")}>{t("voices.loopConsonant")}</Button>}
    </>}
    selection={null}
    process={<><Button size="sm" variant="primary" isDisabled={disabled || blocked || !draft.ready || !media} data-testid="voice-library-save-take"
      onPress={commit}>{action}</Button>{secondary}</>}>
    {run !== undefined && <small data-testid="voice-run-details">{runDetails(run, onset)}</small>}
    <Disclosure title={t("voices.precise")}><div className={s.fields}>
      {MARK_NAMES.map((id) => <label key={id}>{t(`voices.mark.${id}`)}<NumberField label={t(`voices.mark.${id}`)} value={v[id]} step={MARK_STEP} minValue={0} maxValue={duration} onChange={(value) => marker(id, value)} /></label>)}
    </div><small>{t("voices.fixedHint")}</small></Disclosure>
    {!!invalid.length && <Callout tone="warn">{t("voices.invalidRegion")}</Callout>}
    <VoiceRegions drag={<VoiceDrag testId="voice-region-drag" prepare={prepareVoice(rangeClip, active)} />}
      cut={v} usage={usage} change={change} active={active} select={select} duration={duration}
      cell={request.key} invalid={invalid.map((r) => r.id)} play={(r, context) => {
        const a = context ? Math.max(0, r.start - 0.5) : r.start;
        const b = context ? Math.min(duration, r.end + 0.5) : r.end;
        void playVoice({ ...request, marks: { start: a, onset: a, fixed: a, end: b } }, raw.id, raw.name);
      }} />
    <Button variant="flat" size="sm" onPress={() => {
      const app = useApp.getState();
      app.setSourceJump({ sourceId: raw.sourceId, assetId: raw.assetId, a: raw.sourceStart, b: raw.sourceEnd });
      app.setPage("sources");
    }}>{t("voices.openSource")}</Button>
  </WaveCard>;
}
