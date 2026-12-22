import type { DerivedSample } from "../api/types";

// 图层（所有者 2026-10-09）：sub = 文本层的段；hint = 音效提示（可开关，所有轨可见）；seg = 区段标签与 OP/ED；ph = 音素；derived = 派生采样
export type LayerId = "sub" | "hint" | "seg" | "ph" | "none";
export type LaneId = "sub" | "hint" | "seg" | "ph" | "derived";
export type Derived = DerivedSample;
export const ENTITY: Record<string, "segment" | "sfx_hint" | "range_tag" | "oped"> = { segment: "segment", hint: "sfx_hint", tag: "range_tag", oped: "oped" };
export const VOWEL_LABELS = new Set(["a", "i", "u", "e", "o", "N", "cl"]);
