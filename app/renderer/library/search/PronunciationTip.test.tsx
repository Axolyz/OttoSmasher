import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { PronunciationMeasure, PronunciationParams } from "../../api/types";
import { PronunciationTip } from "./PronunciationTip";

afterEach(cleanup);

function sound(label: string, overrides: Partial<PronunciationMeasure> = {}): PronunciationMeasure {
  return { label, start: 1, end: 1.28, effectiveMs: 280, midi: 61.32, spread: 18, ...overrides };
}
const vowel = sound("a", { voicedRun: { start: 1.024, end: 1.26 } });

function show(sounds: PronunciationMeasure[], query: PronunciationParams, issues: string[] = []) {
  const hit = { id: "h", sampleId: "s", assetId: "a", name: "", speaker: null, sounds, cuts: [], issues };
  return render(<PronunciationTip query={query} hit={hit} />).container.textContent;
}

it("uses the stable segment for a vowel even when a wildcard covers a compound consonant", () => {
  const text = show([sound("ky", { effectiveMs: 46 }), vowel],
    { phones: "C V", conditions: [{}, { targetMs: 200, targetMidi: 62 }] }, ["speaker-uncertain"]);
  for (const v of ["1 · ky", "2 · a", "有效 280 ms", "稳定段 236 ms", "24 ms", "余 36 ms", "C♯4 +32¢", "升 68¢", "人物待确认"])
    expect(text).toContain(v);
});

it("aligns a literal compound across two measurements and does not misplace the vowel targets", () => {
  const text = show([sound("k", { end: 1.06 }), sound("y", { start: 1.06, end: 1.1 }), vowel],
    { phones: "ky a", conditions: [{ targetMs: 50 }, { targetMs: 472, targetMidi: 61 }] });
  for (const v of ["1 · k y", "有效 100 ms", "压短至 0.5×", "2 · a", "拉长至 2×", "降 32¢"]) expect(text).toContain(v);
});

it("never substitutes effective duration for a missing stable measurement", () => {
  const text = show([sound("N", { voicedRun: null, midi: null, spread: null })],
    { phones: "N", conditions: [{ targetMs: 100, targetMidi: 60 }] });
  for (const v of ["稳定段未知", "100 ms · —", "C4 · —", "波动 —"]) expect(text).toContain(v);
  expect(text).not.toContain("够用");
});

it("keeps the original indices for late conditions and omits the zero-consonant marker", () => {
  const text = show(Array(7).fill(vowel), { phones: "- V a a a a a a", rank: "voiced",
    conditions: [{}, {}, {}, {}, {}, { minMs: 30 }, { targetMs: 236 }] });
  expect(text).toContain("6 · a");
  expect(text).toContain("7 · a");
  expect(text).toContain("另有 3 个音");
  expect(text).not.toContain("3 · a");
  expect(text).toContain("236 ms · 吻合");
});
