import type { AssetInfo, SourceDetail, SourceStream } from "../api/types";
import { t } from "../i18n";

/** An empty field clears the BPM. Undefined means the input is invalid. */
export function parseOriginalBpm(input: string): number | null | undefined {
  if (!input.trim()) return null;
  const bpm = Number(input.trim());
  return Number.isFinite(bpm) && bpm >= 20 && bpm <= 400 ? bpm : undefined;
}

export function analysisStreams(source: SourceDetail, assets: AssetInfo[]): SourceStream[] {
  const bound = new Set(assets.filter((asset) => asset.origin === "stream").map((asset) => asset.stream_ordinal));
  return source.streams.filter((stream) => stream.kind === "audio" && (stream.ordinal === source.default_audio_stream || bound.has(stream.ordinal)));
}

export function analysisStreamOption(stream: SourceStream) {
  return {
    id: String(stream.ordinal),
    label: [t("sources.trackN", { n: stream.ordinal + 1 }), stream.language ?? t("sources.langUnknown"), stream.title ?? stream.codec ?? ""].filter(Boolean).join(" · "),
  };
}
