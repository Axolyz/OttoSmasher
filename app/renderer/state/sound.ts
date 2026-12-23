import { deliver, type Delivery } from "./delivery";
import { useApp } from "./store";
import { call } from "../api/core";
import type { AudioExportParams, AudioRenderParams, RhythmSound, SampleSound, VideoExportParams } from "../api/types";
import { exportWords } from "../exportWords";

type Options = Partial<Pick<SampleSound, "plan" | "mora" | "longVowel">>;
export function rhythmOptions(opts: Options = {}) {
  return { plan: opts.plan ?? "near_fast", mora: opts.mora ?? false, longVowel: opts.longVowel ?? false };
}

export function sampleSound(id: string, version: SampleSound["version"], opts?: Options): SampleSound {
  return { kind: "sample", id, version, ...rhythmOptions(opts) };
}

export function renderSound(target: AudioRenderParams["target"], sound: RhythmSound = "voice") {
  return call("audio.render", { target, sound });
}

export function exportSound(target: AudioExportParams["target"], dragOut = false, session?: Delivery) {
  return deliver(dragOut, opts => call("audio.export", { target, dragOut, words: exportWords(), ...opts }), session);
}

// Guard the dock against late completions, including intervening WAV exports.
let sequence = 0;
const pending = new Map<string, { publish: (paths: string[]) => void; managed: boolean }>();
export function reserveVideo() {
  const ticket = ++sequence;
  const before = useApp.getState().lastExport;
  return (paths: string[]) => {
    const app = useApp.getState();
    if (ticket === sequence && app.lastExport === before && paths.length) app.setLastExport(paths);
  };
}

export function forgetVideo(id: string) { pending.delete(id); }

export function videoCompleted(id: string, path: string) {
  const request = pending.get(id);
  pending.delete(id);
  if (!request) useApp.getState().setLastExport([path]);
  else if (!request.managed) request.publish([path]);
  return !!request?.managed;
}

export async function exportVideoClip(target: VideoExportParams["target"], options: Omit<VideoExportParams, "target" | "words"> = {}, publish = reserveVideo(), session?: Delivery) {
  const result = await deliver(options.delivery === "drag", opts => call("video.export", { target, words: exportWords(), ...options, ...opts }), session);
  const managed = options.delivery === "group" || options.delivery === "drag";
  if (result.job) pending.set(result.job.id, { publish, managed });
  if (!managed && result.path) publish([result.path]);
  return result;
}
