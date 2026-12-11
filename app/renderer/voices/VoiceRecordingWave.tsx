import { Play, Repeat2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { call } from "../api/core";
import type { VoiceLibraryAudition, VoiceLibraryRaw } from "../api/types";
import { Button } from "../components/Button";
import { Disclosure } from "../components/Controls";
import { NumberField } from "../components/Fields";
import { WaveCard, WaveTitle } from "../components/WaveCard";
import { t } from "../i18n";
import { Timeline, type Curve, type Layer, type TimelineHandle } from "../sources/Timeline";
import { auditionPosition, startAudition, stopAudition, useAudition } from "../state/audition";
import { useApp } from "../state/store";
import { marks, report, useDraft } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

const MARK_STEP = 0.001;

export async function playVoice(p: VoiceLibraryAudition, id: string, name: string) {
  await startAudition({ target: { kind: "voiceLibrary", id }, name }, async () => {
    const result = await call("voiceLibrary.audition", p);
    if (result.audio) return { ...result.audio, loop: p.mode === "loop" || p.mode === "seam" };
    return { ...result.render!, plan: null, bpm: null, originalSpeed: true, loop: p.mode === "loop" || p.mode === "seam" };
  });
  const active = useAudition.getState().current?.request.target;
  return active?.kind === "voiceLibrary" && active.id === id;
}

function float32(bytes: Uint8Array) {
  return new Float32Array(Uint8Array.from(bytes).buffer);
}

export function RecordingWave({ raw, request, draftKey, revision, action, disabled, save }: {
  raw: VoiceLibraryRaw;
  request: VoiceLibraryAudition;
  draftKey: string;
  revision: string;
  action: string;
  disabled: boolean;
  save: (values: ReturnType<typeof marks>) => Promise<boolean>;
}) {
  const draft = useDraft(draftKey, revision, marks(raw));
  const v = draft.value;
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
    if (key === "start") {
      const start = Math.max(0, Math.min(time, v.end - MARK_STEP));
      const onset = Math.max(v.onset, start);
      draft.save({ ...v, start, onset, fixed: Math.max(v.fixed, onset) });
      return;
    }
    if (key === "end") {
      const end = Math.min(duration, Math.max(v.start + MARK_STEP, time));
      const fixed = Math.min(v.fixed, Math.max(v.start, end - MARK_STEP));
      draft.save({ ...v, end, fixed, onset: Math.min(v.onset, fixed) });
      return;
    }
    const [lo, hi] = key === "onset" ? [v.start, v.fixed] : [v.onset, Math.max(v.onset, v.end - MARK_STEP)];
    draft.save({ ...v, [key]: Math.min(hi, Math.max(lo, time)) });
  };
  const play = (mode: VoiceLibraryAudition["mode"]) => void playVoice({ ...request, mode, marks: v }, raw.id, raw.name);
  const names = ["start", "onset", "fixed", "end"] as const;
  return <WaveCard testId="voice-library-wave" title={<WaveTitle><span data-user-data>{raw.name}</span></WaveTitle>}
    fitLabel={t("voices.fit")} onFit={() => wave.current?.fit()} onZoomSel={() => wave.current?.zoomTo(v.start, v.end)} zoomSelDisabled={!media}
    spectrum={spectrum} onSpectrum={setSpectrum} spectrumTestId="voice-library-spectrum"
    timeline={<Timeline ref={wave} assetId={raw.assetId} assetDuration={duration} duration={duration} bounds={bound}
      playhead={() => {
        const pos = auditionPosition();
        const detail = useAudition.getState().current?.details?.assetStart;
        return playing && pos != null && detail != null ? pos + detail : cursor;
      }} playing={playing} selection={{ a: v.start, b: v.end }}
      curve={media?.curve} overlay={media?.layer} spectrum={spectrum} onSeek={setCursor} onPlayFrom={() => play("cut")}
      onSelection={(range) => { if (range && range.a <= v.onset && range.b > v.fixed) draft.save({ ...v, start: range.a, end: range.b }); }}
      markers={names.map((id) => ({ id, time: v[id], label: t(`voices.mark.${id}`), selectionEdge: id === "start" || id === "end" }))}
      onMoveMarker={(id, time) => marker(id as keyof typeof v, time)} />}
    play={<>
      <Button size="sm" icon={<Play />} onPress={() => playing ? stopAudition() : play("cut")}>{t(playing ? "voices.stop" : "voices.listen")}</Button>
      <Button size="sm" onPress={() => play("context")}>{t("voices.context")}</Button>
      <Button size="sm" icon={<Repeat2 />} onPress={() => play("loop")}>{t("voices.loopOnset")}</Button>
      {raw.transition?.consonantStart != null && <Button size="sm" onPress={() => play("seam")}>{t("voices.loopConsonant")}</Button>}
    </>}
    selection={null}
    process={<Button size="sm" variant="primary" isDisabled={disabled || !draft.ready || !media} data-testid="voice-library-save-take"
      onPress={() => void save(v).then((ok) => { if (ok) draft.clear(); })}>{action}</Button>}>
    <Disclosure title={t("voices.precise")}><div className={s.fields}>
      {names.map((id) => <label key={id}>{t(`voices.mark.${id}`)}<NumberField label={t(`voices.mark.${id}`)} value={v[id]} step={MARK_STEP} minValue={0} maxValue={duration} onChange={(value) => marker(id, value)} /></label>)}
    </div></Disclosure>
    <Button variant="flat" size="sm" onPress={() => {
      const app = useApp.getState();
      app.setSourceJump({ sourceId: raw.sourceId, assetId: raw.assetId, a: raw.sourceStart, b: raw.sourceEnd });
      app.setPage("sources");
    }}>{t("voices.openSource")}</Button>
  </WaveCard>;
}
