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

export function exportSound(target: AudioExportParams["target"], dragOut = false) {
  return call("audio.export", { target, dragOut, words: exportWords() });
}

export function exportVideoClip(target: VideoExportParams["target"], options: Omit<VideoExportParams, "target" | "words"> = {}) {
  return call("video.export", { target, words: exportWords(), ...options });
}
