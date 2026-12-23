import { deliver } from "./delivery";
import { exportWords } from "../exportWords";
// 试听入口共用当前请求与结束处理（ARCHITECTURE §10.1）。
import { create } from "zustand";
import type { PlayerState } from "../../shared/protocol";
import { call, showFailure } from "../api/core";
import type { HitRefParams, RhythmRendered, RhythmSound } from "../api/types";
import type { AudioFile } from "../components/AudioButton";
import { exportSound } from "./sound";
import type { Position } from "./navigation";

export type AuditionVersion = "original" | "stretched";

type AuditionTarget = (
  | { kind: "sample"; sampleId: string }
  | { kind: "hit"; ref: HitRefParams }
  | { kind: "stem"; assetId: string }
  | { kind: "voicebank" | "voiceLibrary"; id: string }
  | { kind: "flatten" | "source" }
) & { location?: Position };

interface AuditionRequest {
  target: AuditionTarget;
  name: string;
  version?: AuditionVersion;
  sound?: RhythmSound;
}

export type AuditionAudio =
  | { assetId: string; sampleId?: string | null; start: number; end: number; loop?: boolean; content?: string; track?: string } // 资产局部秒
  | (Pick<RhythmRendered, "key" | "duration" | "plan" | "bpm" | "originalSpeed"> & { assetStart?: number; loop?: boolean });

export type AuditionDetails = Pick<RhythmRendered, "duration" | "plan" | "bpm" | "originalSpeed"> & {
  assetStart: number | null; // 只有能从试听本地秒换算到资产局部秒时才有值
};

interface Audition {
  request: Required<AuditionRequest>;
  details: AuditionDetails | null;
}

interface Snapshot extends Audition {
  audio: AuditionAudio;
  details: AuditionDetails;
}

export const useAudition = create<{
  current: Audition | null;
  last: Snapshot | null;
  sourceStart: number | null;
}>(() => ({ current: null, last: null, sourceStart: null }));
let pending: Snapshot | null = null;
let source: { gen: number; start: number; snapshot: Snapshot } | null = null;

function releaseSource() {
  source = null;
  if (useAudition.getState().sourceStart != null) useAudition.setState({ sourceStart: null });
}

export function stopSourceRange() {
  releaseSource();
  window.otto.player.pause();
}

export function audioFile(name: string, prepare: () => AuditionAudio | Promise<AuditionAudio>): AudioFile {
  return async (dragOut) => {
    const audio = await prepare();
    if ("voiceLibrary" in audio && audio.voiceLibrary) {
      const options = { dragOut, voiceLibrary: true, words: exportWords() };
      if ("key" in audio) return [(await call("exports.render", { ...options, key: audio.key, content: name })).path];
      return [(await call("audio.export", { ...options, target: { kind: "range", assetId: audio.assetId,
        start: audio.start, end: audio.end, content: name } })).path];
    }
    if ("key" in audio) return [(await deliver(dragOut, opts => call("exports.render", { key: audio.key, content: name, dragOut, words: exportWords(), ...opts }))).path];
    const { assetId, start, end, track, content } = audio;
    if (track != null) return [(await exportSound({ kind: "named", assetId, start, end, content: content ?? name, track }, dragOut)).path];
    return [(await exportSound({ kind: "range", assetId, sampleId: audio.sampleId ?? null, start, end, content: content ?? null }, dragOut)).path];
  };
}

function remember(snapshot: Snapshot) {
  const previous = useAudition.getState().last;
  if (previous === snapshot) return;
  useAudition.setState({ last: snapshot });
  const key = "key" in snapshot.audio ? snapshot.audio.key : null;
  if (key || (previous && "key" in previous.audio)) void call("playback.retainRender", { key }).catch(reportError);
}

// The source player uses source seconds. Only the asset-local snapshot is replayed/exported.
export function sourceAudition(sourceId: string, a: number, b: number, audio: Extract<AuditionAudio, { assetId: string }>, name: string) {
  if (useAudition.getState().current) stopAudition();
  releaseSource();
  source = { gen: window.otto.player.playRange(a, b, audio.loop), start: a, snapshot: {
    request: { target: { kind: "source", location: { page: "sources", sourceId, assetId: audio.assetId, a, b } }, name, version: "original", sound: "voice" }, audio,
    details: { duration: audio.end - audio.start, assetStart: audio.start, originalSpeed: false, bpm: null, plan: null },
  } };
}

let gen: number | null = null;
let started = false;
let lastSample: { id: string; position: number | null } | null = null;

/** 试听本地秒。在引擎开始本次播放之前，上一段的时间不能拿来画播放头。 */
export function auditionPosition(): number | null {
  return started ? window.otto.player.position("audition") : null;
}

export function sampleAuditionPosition(sampleId: string): number | null {
  const current = useAudition.getState().current;
  const target = current?.request.target;
  if (target?.kind !== "sample" || target.sampleId !== sampleId || current?.details?.assetStart == null) return null;
  const pos = auditionPosition();
  return pos == null ? null : current.details.assetStart + pos;
}

export function lastSampleAuditionPosition(sampleId: string): number | null {
  return lastSample?.id === sampleId ? lastSample.position : null;
}

function finish(position: number | null): void {
  const current = useAudition.getState().current;
  const target = current?.request.target;
  if (target?.kind === "sample" && current?.request.version === "original") {
    const start = current.details?.assetStart;
    lastSample = { id: target.sampleId, position: start == null || position == null ? null : start + position };
  }
  pending = null;
  gen = null;
  started = false;
  useAudition.setState({ current: null });
}


export function onAuditionState(state: PlayerState): void {
  const success = state.ended || (state.playing && !state.loading && state.time != null);
  if (state.player === "source") {
    if (!source || state.gen < source.gen) return;
    if (state.gen > source.gen || state.error) return releaseSource();
    if (success && useAudition.getState().sourceStart == null) {
      remember(source.snapshot);
      useAudition.setState({ sourceStart: source.start });
    }
    if (state.ended || (!state.playing && useAudition.getState().sourceStart != null)) releaseSource();
    return;
  }
  if (gen == null || state.gen < gen) return;
  if (state.gen === gen && !state.error && success && pending) {
    remember(pending);
    pending = null;
  }
  if (state.gen > gen) {
    finish(auditionPosition()); // 原片接管时，引擎先结束当前试听
  } else if (state.error) {
    stopAudition();
    showFailure(state.error);
  } else if (state.ended) {
    finish(state.time);
  } else if (state.playing && !state.loading && state.time != null) {
    started = true;
  }
}

export function stopAudition(): void {
  finish(auditionPosition());
  window.otto.player.stopAudition();
}

/** 准备可以异步完成。只让仍是当前的请求启动播放器或报告失败。 */
export async function startAudition(
  { target, name, version = "original", sound = "voice" }: AuditionRequest,
  prepare: () => AuditionAudio | Promise<AuditionAudio>,
): Promise<void> {
  if (useAudition.getState().current) stopAudition();
  releaseSource();
  const request = { target, name, version, sound };
  const isCurrent = () => useAudition.getState().current?.request === request;
  useAudition.setState({ current: { request, details: null } });
  try {
    const audio = await prepare();
    if (!isCurrent()) return;
    const details = "assetId" in audio
      ? { duration: audio.end - audio.start, plan: null, bpm: null, originalSpeed: false, assetStart: audio.start }
      : { duration: audio.duration, plan: audio.plan, bpm: audio.bpm, originalSpeed: audio.originalSpeed, assetStart: audio.assetStart ?? null };
    pending = { request, audio, details };
    useAudition.setState({ current: { request, details } });
    const onBegin = (value: number) => {
      if (isCurrent()) gen = value;
    };
    if ("assetId" in audio) {
      const sampleId = target.kind === "sample" ? target.sampleId : undefined;
      await window.otto.player.audition(audio.assetId, audio.start, audio.end, audio.loop, sampleId, onBegin);
    } else {
      await window.otto.player.auditionRender(audio.key, audio.loop, onBegin);
    }
  } catch (e) {
    if (isCurrent()) {
      stopAudition();
      showFailure(e);
    }
  }
}
