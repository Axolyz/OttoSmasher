import type { PitchSourceScope, PronunciationParams, ResultHeader, SearchPitchParams, SpeechQueryInput, VoiceLibraryScope } from "../../api/types";
import { t } from "../../i18n";
import { normScope, scopeSummary } from "../FindBar";
import { blockLabel, speechRankDefaults, weightMultiplier } from "./SpeechComposer";

export type ScopeOrigin = { kind: "agent" | "lookup"; number: number } | { kind: "source"; name: string };

// DECISIONS §13. A result owns its original filters. Never derive them from its hits or the current browse tab.
export function resultScope(h: Pick<ResultHeader, "kind" | "scope">): PitchSourceScope {
  if (h.kind !== "pronunciation") {
    const { roles, ...filters } = (h.scope as Pick<SearchPitchParams, "scope">).scope ?? {};
    return roles?.length ? { ...filters, roles } : filters;
  }
  const { filters = {}, sampleIds } = h.scope as VoiceLibraryScope;
  if (!sampleIds) return filters;
  // CLI pronunciation requests can specify both a frozen ID set and a sample filter.
  const allowed = filters.orderedIds && new Set(filters.orderedIds);
  return { ...filters, orderedIds: allowed ? sampleIds.filter(id => allowed.has(id)) : sampleIds };
}

export function describeScope(scope: PitchSourceScope, tracks: boolean, origin?: ScopeOrigin) {
  const parts = [
    scope.orderedIds && origin && origin.kind !== "source" && t(origin.kind === "agent" ? "library.temporary" : "library.lookupResults", { n: origin.number }),
    scope.orderedIds && t("search.range.selection", { n: new Set(scope.orderedIds).size }),
    scope.sourceId && t("scope.sourceChip", { name: origin?.kind === "source" ? origin.name : scope.sourceId }),
    scope.createdBySession != null && t("search.range.session", { id: scope.createdBySession }),
    scope.text && `“${scope.text}”`,
    scope.projectTag,
    scope.natures?.map(n => t(`nature.${n}`)).join(", "),
    scope.starred && t("library.starredOnly"),
    scope.languages?.join(", "),
    scope.tags && scopeSummary(normScope(scope.tags)),
    scope.expr,
    scope.roles?.map(r => t(r === "mix" ? "track.mix" : `role.${r}`)).join(", "),
  ].filter(Boolean);
  return [t(tracks ? "search.range.tracks" : "search.range.samples"), ...(parts.length ? parts : [t("library.all")])].join(" · ");
}

export function describeQuery(h: Pick<ResultHeader, "kind" | "query">) {
  const kind = t(`search.kind.${h.kind}`);
  if (h.kind === "pronunciation") {
    const q = h.query as PronunciationParams;
    const order = q.rank ?? (q.conditions?.some(rule => rule.targetMs != null) ? "target" : "duration");
    const rank = order === "voiced" ? "voices.voicedFirst" : order === "stable" ? "voices.stableFirst"
      : order === "target" || order === "pitch" ? "pron.target" : "voices.durationFirst";
    const limits = q.conditions?.map((rule, i) => {
      const values = (["minMs", "maxMs", "maxSpread", "targetMs", "targetMidi"] as const)
        .filter(k => rule[k] != null).map(k => `${t(`pron.${k}`)} ${rule[k]}`);
      return values.length ? `#${i + 1} ${values.join(", ")}` : "";
    }) ?? [];
    return [kind, q.phones, q.character, t(rank), ...limits].filter(Boolean).join(" · ");
  }
  if (h.kind === "pitch") {
    const q = h.query as SearchPitchParams;
    const band = (b: { low: string; high?: string | null }) => b.high ? `${b.low}–${b.high}` : b.low;
    const notes = q.blocks.map(b => `${band(b)}${b.glide ? "→" + band(b.glide) : ""} ${b.seconds} s`);
    return [kind, notes.join(" / "), q.params?.ignoreOctave && t("search.pitch.ignoreOctave"),
      q.params?.tolerance != null && `±${q.params.tolerance} ¢`].filter(Boolean).join(" · ");
  }
  const q = h.query as SpeechQueryInput;
  const blocks = q.blocks.map(b => [blockLabel(b, t("search.speech.add")), b.character, b.note && t("search.speech.beatsRange", { a: b.note[0]!, b: b.note[1]! })].filter(Boolean).join(" "));
  const weights = q.strategy === "rank" ? ["rhythmWeight", "speedPreference", "deformWeight"] as const : ["speedPreference", "deformWeight"] as const;
  const percent = (k: "maxDeviation" | "meanDeviation") => q[k] == null ? speechRankDefaults[k] : +(q[k] * 100).toFixed(4);
  const details = q.strategy === "strict" || q.strategy === "rank" ? [
    q.strategy === "rank" && t("search.speech.maxDeviation") + " " + percent("maxDeviation"),
    q.strategy === "rank" && t("search.speech.meanDeviation") + " " + percent("meanDeviation"),
    q.speedRange && t("search.speech.speedLimit") + " " + q.speedRange.join("–") + "×",
    ...weights.map(k => t(`search.speech.${k}`) + " " + (q[k] === 0 ? t("common.off") : weightMultiplier(k, q[k] ?? speechRankDefaults[k]) + "×")),
  ] : [];
  return [kind, blocks.join(" / "), t(`search.speech.strategy.${q.strategy ?? "free"}`), ...details,
    q.edge && q.edge !== "any" && t(`search.speech.edge.${q.edge}`)].filter(Boolean).join(" · ");
}
