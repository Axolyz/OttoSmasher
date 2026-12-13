import type { SubtitleEndpoint } from "../api/types";
import { t } from "../i18n";

// 句外最多观测 500 ms。达到上限时只知道下界。
export const measuredOutside = (ms: number) => ms >= 500 ? "≥500" : ms;

export function evidence(edge: SubtitleEndpoint) {
  const m = edge.measurement;
  const parts = [];
  if (edge.outsideSource) parts.push(t("qc.outside"));
  if (edge.gapMs != null && edge.gapMs < 0) parts.push(t("qc.overlap", { ms: -edge.gapMs }));
  const ms = !m ? null : edge.reason === "padding" ? m.quietMs : measuredOutside(m.outsideMs);
  parts.push(t(`qc.reason.${edge.reason}`, { ms: ms ?? 0 }));
  return parts.join(" · ");
}
