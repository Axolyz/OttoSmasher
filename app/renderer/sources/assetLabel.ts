import type { AssetRecord } from "../api/types";
import { t } from "../i18n";

export function assetLabel(a: AssetRecord | null): string {
  if (!a) return "";
  if (a.origin === "stream") return `${t("track.mix")} · ${t("sources.trackN", { n: (a.stream_ordinal ?? 0) + 1 })}`;
  if (a.origin === "flatten" || a.origin === "reimport") {
    const target = (a.production?.target as { name?: string } | undefined)?.name;
    return [t(`track.origin.${a.origin}`), target].filter(Boolean).join(" · ");
  }
  const model = typeof a.production?.model === "string" ? a.production.model : "";
  return [model, a.stem_name].filter(Boolean).join(" · ");
}
