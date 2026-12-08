import { ExternalLink, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { call } from "../api/core";
import type { AssetRecord } from "../api/types";
import { Button } from "../components/Button";
import { TimeField } from "../components/Fields";
import { WaveCard, WaveTitle } from "../components/WaveCard";
import { t } from "../i18n";
import { Timeline, type Curve, type Layer, type LayerBand, type Sel, type TimelineHandle } from "../sources/Timeline";
import { auditionPosition, startAudition, stopAudition, useAudition } from "../state/audition";
import { useApp } from "../state/store";
import s from "./Tools.module.css";

interface ReviewRegion {
  id: string;
  name: string;
  assetId: string;
  sourceId: string;
  start: number;
  end: number;
  sourceRange: number[];
}

export interface ReviewPhone {
  label: string;
  start: number;
  end: number;
}

function floats(bytes: Uint8Array): Float32Array {
  return new Float32Array(Uint8Array.from(bytes).buffer);
}

function phoneLayer(phones: ReviewPhone[], label: string, focus?: string): Layer {
  return {
    id: "phones",
    label,
    bands: phones.map((phone, index) => ({
      id: String(index),
      a: phone.start,
      b: phone.end,
      label: phone.label,
      strong: focus === String(index),
      tone: /^(pau|sil|SP|AP)$/u.test(phone.label) ? "pause" : /^[aiueoN]+$/u.test(phone.label) ? "vowel" : "consonant",
    })),
  };
}

export function ReviewWave(props: {
  region: ReviewRegion;
  range: Sel;
  context?: number[];
  onRange: (range: Sel) => void;
  rangeDisabled?: boolean;
  phones?: ReviewPhone[];
  reference?: ReviewPhone[];
  referenceLabel?: string;
  lanes?: Layer[];
  phoneFocus?: string;
  onPhoneFocus?: (id: string | null) => void;
  onPhones?: (phones: ReviewPhone[]) => void;
}) {
  const { region, range } = props;
  const [media, setMedia] = useState<{ asset: AssetRecord; curve: Curve | null; phones: ReviewPhone[] } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [cursor, setCursor] = useState(region.start);
  const [spectrum, setSpectrum] = useState<"log" | "linear" | "mel" | null>(null);
  const timeline = useRef<TimelineHandle>(null);
  const playing = useAudition((st) => st.current?.request.target.kind === "voicebank" && st.current.request.target.id === region.id);
  const key = region.id;
  useEffect(() => {
    let current = true;
    setMedia(null);
    setUnavailable(false);
    void call("assets.get", { id: region.assetId }).then(async (asset) => {
      const start = Math.max(0, region.start - 0.45);
      const end = Math.min(asset.duration, region.end + 0.45);
      const frame = { assetId: region.assetId, start, end };
      const [measurement, alignment] = await Promise.allSettled([call("measure.f0", frame), call("speech.forAsset", frame)]);
      if (!current) return;
      let curve: Curve | null = null;
      if (measurement.status === "fulfilled" && measurement.value.measured > 0) {
        const { t0, step, f0, confidence } = measurement.value;
        const values = floats(f0);
        const confidenceValues = floats(confidence);
        for (let i = 0; i < values.length; i += 1) if ((confidenceValues[i] ?? 0) < 0.5) values[i] = NaN;
        curve = { t0, step, values };
      }
      setMedia({ asset, curve, phones: alignment.status === "fulfilled" ? alignment.value.flatMap((entry) => entry.phones) : [] });
    }, () => {
      if (current) setUnavailable(true);
    });
    return () => {
      current = false;
      const active = useAudition.getState().current?.request.target;
      if (active?.kind === "voicebank" && active.id === key) stopAudition();
    };
  }, [key, region.assetId, region.start, region.end]);

  const play = (start: number, end: number) => {
    if (end > start) void startAudition({ target: { kind: "voicebank", id: key }, name: region.name }, () => ({ assetId: region.assetId, start, end }));
  };
  const bounds: [number, number] = [Math.max(0, region.start - 0.45), Math.min(media?.asset.duration ?? region.end, region.end + 0.45)];
  const contextStart = props.context?.[0] ?? bounds[0];
  const contextEnd = props.context?.[1] ?? bounds[1];
  const playBoundary = (time: number) => play(Math.max(bounds[0], time - 0.18), Math.min(bounds[1], time + 0.18));
  const openSource = () => {
    const [a, b] = region.sourceRange;
    if (a === undefined || b === undefined) return;
    const app = useApp.getState();
    app.setSourceJump({ sourceId: region.sourceId, a, b });
    app.setPage("sources");
  };
  const overlay = phoneLayer(props.phones ?? media?.phones ?? [], t("voicebank.phones"), props.phoneFocus);
  const adjust = (bands: LayerBand[]) => props.onPhones?.(bands.map((band) => ({ label: band.label, start: band.a, end: band.b })));
  const canEdit = !!props.onPhones && overlay.bands.length > 0;
  return (
    <div className={s.wave}>
      <WaveCard
        testId="voicebank-wave"
        ariaLabel={t("voicebank.wave")}
        title={<WaveTitle>{t("voicebank.wave")}</WaveTitle>}
        spectrumTestId="voicebank-spectrum"
        spectrum={spectrum}
        onSpectrum={setSpectrum}
        fitLabel={t("voicebank.fit")}
        onFit={() => timeline.current?.zoomTo(...bounds)}
        onZoomSel={() => timeline.current?.zoomTo(range.a, range.b)}
        zoomSelDisabled={!media}
        play={<>
        <Button size="sm" icon={playing ? <Pause /> : <Play />} onPress={() => playing ? stopAudition() : play(range.a, range.b)} data-testid="voicebank-play">
          {t(playing ? "voicebank.stop" : "voicebank.playClip")}
        </Button>
        <Button size="sm" icon={<Play />} isDisabled={!media} onPress={() => play(contextStart, contextEnd)}>{t("voicebank.playContext")}</Button>
        <Button size="sm" variant="flat" icon={<ExternalLink />} onPress={openSource}>{t("voicebank.source")}</Button>
        </>}
        selection={<>
        <TimeField isDisabled={props.rangeDisabled} value={range.a} label={t("voicebank.start")} onCommit={(a) => {
          if (a < bounds[0] || a >= range.b) return false;
          props.onRange({ a, b: range.b });
          return true;
        }} />
        <TimeField isDisabled={props.rangeDisabled} value={range.b} label={t("voicebank.end")} onCommit={(b) => {
          if (b <= range.a || b > bounds[1]) return false;
          props.onRange({ a: range.a, b });
          return true;
        }} />
        </>}
        process={<>
          <Button size="sm" variant="flat" isDisabled={!media} onPress={() => playBoundary(range.a)}>{t("voicebank.playStart")}</Button>
          <Button size="sm" variant="flat" isDisabled={!media} onPress={() => playBoundary(range.b)}>{t("voicebank.playEnd")}</Button>
        </>}
          timeline={media ? (
            <Timeline
              ref={timeline}
              assetId={region.assetId}
              duration={media.asset.duration}
              bounds={bounds}
              viewKey={key}
              playhead={() => {
                const active = useAudition.getState().current;
                if (active?.request.target.kind !== "voicebank" || active.request.target.id !== key) return cursor;
                const time = auditionPosition();
                return time === null ? cursor : (active.details?.assetStart ?? range.a) + time;
              }}
              playing={playing}
              selection={range}
              onSelection={(selection) => selection && !props.rangeDisabled && props.onRange(selection)}
              onSeek={setCursor}
              onPlayFrom={(start) => play(start, Math.max(range.b, bounds[1]))}
              overlay={overlay}
              lanes={props.reference ? [phoneLayer(props.reference, props.referenceLabel ?? t("voicebank.reference")), ...(props.lanes ?? [])] : props.lanes ?? []}
              curve={media.curve}
              spectrum={spectrum}
              editing={canEdit}
              editFocus={props.phoneFocus}
              onEditFocus={props.onPhoneFocus}
              onEditBands={canEdit ? adjust : undefined}
            />
          ) : <p className={s.hint}>{t(unavailable ? "voicebank.waveUnavailable" : "voicebank.waveWait")}</p>}
      />
    </div>
  );
}
