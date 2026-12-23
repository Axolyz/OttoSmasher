import { openSource } from "../state/navigation";
import { AudioButton } from "../components/AudioButton";
import { audioFile } from "../state/audition";
import { Info, Repeat2 } from "lucide-react";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { call } from "../api/core";
import type { VoiceLibraryAudition, VoiceLibraryRaw } from "../api/types";
import { Button } from "../components/Button";
import { AnchoredPanel } from "../components/Panel";
import { useVoiceDrag, exportVoice } from "./VoiceDrag";
import { Disclosure } from "../components/Controls";
import { NumberField } from "../components/Fields";
import { WaveCard, WaveTitle } from "../components/WaveCard";
import { t } from "../i18n";
import { Timeline, type Curve, type Layer, type TimelineHandle } from "../sources/Timeline";
import { auditionPosition, startAudition, stopAudition, useAudition } from "../state/audition";

import { MARK_NAMES, MARK_STEP, marks, report, runDetails, useDraft } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

export const prepareVoiceAudio = (p: VoiceLibraryAudition) => async () => {
  const result = await call("voiceLibrary.audition", p);
  const loop = p.mode === "loop" || p.mode === "seam";
  if (result.audio) return { ...result.audio, voiceLibrary: true, loop };
  return { ...result.render!, voiceLibrary: true, plan: null, bpm: null, originalSpeed: true, loop };
};

export async function playVoice(p: VoiceLibraryAudition, id: string, name: string) {
  await startAudition({ target: { kind: "voiceLibrary", id }, name }, prepareVoiceAudio(p));
  const active = useAudition.getState().current?.request.target;
  return active?.kind === "voiceLibrary" && active.id === id;
}

function float32(bytes: Uint8Array) {
  return new Float32Array(Uint8Array.from(bytes).buffer);
}

export type WaveActions = { play: (mode: "cut" | "context") => void; save: () => void };

export function RecordingWave({ details, secondary, controls, preview, raw, request, draftKey, revision, action, disabled, stale, save }: {
  stale?: boolean;
  controls?: Ref<WaveActions>;
  secondary?: ReactNode;
  details?: ReactNode;
  preview?: { mode: "cut" | "context" };
  raw: VoiceLibraryRaw;
  request: VoiceLibraryAudition;
  draftKey: string;
  revision: string;
  action: string;
  disabled: boolean;
  save: (values: ReturnType<typeof marks>) => Promise<boolean>;
}) {
  const draft = useDraft(draftKey, revision, marks(raw));
  const v = marks(raw, draft.value);
  const { start, onset, end } = v;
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
  const bound: [number, number] = [Math.max(0, raw.start - 0.6), Math.min(duration, raw.end + 0.6)];
  const marker = (key: keyof typeof v, time: number) => {
    const a = key === "start" ? Math.max(0, Math.min(time, end - MARK_STEP)) : start;
    const b = key === "end" ? Math.min(duration, Math.max(start + MARK_STEP, time)) : end;
    draft.save(marks(v, { [key]: time, start: a, end: b }));
  };
  const drags = useVoiceDrag();
  const clip = draft.ready && !stale ? { ...request, marks: v } : null;
  const edited = MARK_NAMES.some((key) => raw[key] !== v[key]);
  useImperativeHandle(drags.editor, () => ({
    id: request.takeId ?? raw.id, key: request.key, revision: request.revision, jobId: request.candidate?.jobId, recording: clip,
  }));
  const play = (mode: VoiceLibraryAudition["mode"]) => void playVoice({ ...request, mode, marks: v }, raw.id, raw.name);
  const voiceFile = (mode: VoiceLibraryAudition["mode"]) =>
    audioFile(raw.name, prepareVoiceAudio({ ...request, mode, marks: v }));
  const commit = () => {
    if (!disabled && draft.ready && media) void save(v).then((ok) => { if (ok) draft.clear(); });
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
  return <WaveCard testId="voice-library-wave" data={request.manual ? { manual: "true" } : { fill: "true" }}
    title={<span className={s.waveName}>
      <WaveTitle><span data-user-data>{raw.name}</span></WaveTitle>
    </span>}
    headTail={<AnchoredPanel title={t("voices.details")} placement="bottom end"
      trigger={<Button size="sm" variant="flat" icon={<Info />} aria-label={t("voices.details")} data-testid="voice-details" />}>
      <b data-user-data>{raw.name}</b>
      {details}
      {run !== undefined && <small data-testid="voice-run-details">{runDetails(run, onset)}</small>}
      <Button variant="flat" size="sm" onPress={() => {

        void openSource({ sourceId: raw.sourceId, assetId: raw.assetId, a: raw.sourceStart, b: raw.sourceEnd });
      }}>{t("voices.openSource")}</Button>
    </AnchoredPanel>}
    fitLabel={t("voices.fit")} onFit={() => wave.current?.fit()} onZoomSel={() => wave.current?.zoomTo(v.start, v.end)} zoomSelDisabled={!media}
    spectrum={spectrum} onSpectrum={setSpectrum} spectrumTestId="voice-library-spectrum"
    timeline={<Timeline ref={wave} plotHeight={request.manual ? 180 : "fill"} onDragOut={() => exportVoice(clip)} lanes={lanes} overlayLabelsInLane assetId={raw.assetId} assetDuration={duration} duration={duration} bounds={bound}
      playhead={() => {
        const pos = auditionPosition();
        const detail = useAudition.getState().current?.details?.assetStart;
        return playing && pos != null && detail != null ? pos + detail : cursor;
      }} playing={playing} selection={{ a: v.start, b: v.end }}
      curve={media?.curve} overlay={media?.layer} spectrum={spectrum} onSeek={setCursor} onPlayFrom={() => play("cut")}
      onSelection={(range) => {
        // Dragging left from the beat line can round its x coordinate just past the beat.
        const margin = Math.max(MARK_STEP, wave.current?.secondsPerPixel() ?? 0);
        if (range && range.a <= onset && range.b >= onset + margin) draft.save(marks(v, { start: range.a, end: range.b }));
      }}
      markers={MARK_NAMES.map((id) => ({ id, time: v[id], label: t(`voices.mark.${id}`), selectionEdge: id === "start" || id === "end" }))}
      onMoveMarker={(id, time) => marker(id as keyof typeof v, time)} />}
    play={<>
      <AudioButton legacyExport data-testid="voice-cut-drag" file={(drag) => exportVoice(clip, drag)} playing={playing}
        aria-label={edited ? t(playing ? "voices.stop" : "voices.listen") + " · " + t("voices.dragDraft") : undefined} onPress={() => playing ? stopAudition() : play("cut")}>
        {t(playing ? "voices.stop" : "voices.listen")}
      </AudioButton>
      <AudioButton legacyExport file={voiceFile("context")} onPress={() => play("context")}>{t("voices.context")}</AudioButton>
      <AudioButton legacyExport file={voiceFile("loop")} icon={<Repeat2 />} onPress={() => play("loop")}>{t("voices.loopOnset")}</AudioButton>
      {raw.transition?.consonantStart != null && <AudioButton legacyExport file={voiceFile("seam")} onPress={() => play("seam")}>{t("voices.loopConsonant")}</AudioButton>}
    </>}
    selection={null}
    process={<><Button size="sm" variant="primary" isDisabled={disabled || !draft.ready || !media} data-testid="voice-library-save-take"
      onPress={commit}>{action}</Button>{secondary}</>}>
    <div className={s.precise}><Disclosure title={t("voices.precise")}><div className={s.fields}>
      {MARK_NAMES.map((id) => <label key={id}>{t(`voices.mark.${id}`)}<NumberField label={t(`voices.mark.${id}`)} value={v[id]} step={MARK_STEP} minValue={0} maxValue={duration} onChange={(value) => marker(id, value)} /></label>)}
    </div><small>{t("voices.fixedHint")}</small></Disclosure>
    </div>
  </WaveCard>;
}
