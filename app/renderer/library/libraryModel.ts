import type { EffectiveTag, Nature, ResultRow, RhythmPlan, RhythmSound, SampleRow } from "../api/types";
import { type ChipItem } from "../components/Controls";
import { NATURES } from "../components/NaturePicker";
import { t } from "../i18n";
import { exportWords } from "../exportWords";
import { type ComposerMode } from "./search/Composer";

export const PAGE = 100;
/** 分页（07 §7.1）：一屏一页（默认，按列表高度）或固定 20 / 50 / 100 */
export type PageSize = "fit" | 20 | 50 | 100;
export const PAGE_SIZES: PageSize[] = ["fit", 20, 50, 100];
export const SORTS = ["created", "used", "source", "name", "duration", "rating"] as const;
export type Sort = typeof SORTS[number];
export type Direction = "asc" | "desc";
export const defaultDirection = (key: Sort): Direction => ["created", "used", "rating"].includes(key) ? "desc" : "asc";
/** 每页预留一条命中卡片带，切换当前行不改变页码。 */
export const FIT_ROW_HEIGHT = 72;
export const HIT_CHIPS_HEIGHT = 48;

/** 导出文件名“音轨”段的固定词（随界面语言，规格 12 §12.1） */
export const trackWords = exportWords;
export type Purpose = "all" | Nature;
export const PURPOSES: Purpose[] = ["all", ...NATURES];
export const KEY_OF: Record<Nature, string> = { speech: "1", pitched: "2", unpitched: "3", music: "4", unclassified: "0" };
/** 单音（调谐/非调谐）没有卡拍、没有 REAPER 交接（所有者 2026-10-06） */
export const isSingle = (n: Nature) => n === "pitched" || n === "unpitched";

export type SampleItem = SampleRow & { other?: false; _res?: Extract<ResultRow, { kind: "sample" }>; dead?: boolean };
export type Item = SampleItem | { other: true; checkable: false; id: string; name: string; _res: Exclude<ResultRow, { kind: "sample" }>; dead?: boolean };

export function toItem(r: ResultRow): Item {
  if (r.kind === "sample") return { ...r.sample, _res: r, dead: r.state === "deleted" || r.state === "changed" };
  if (r.kind === "asset") {
    const label = [r.asset.work, r.asset.episode].filter(Boolean).join(" ") || (r.asset.path.split(/[\\/]/).pop() ?? "");
    return { other: true, checkable: false, id: `asset:${r.asset.id}`, name: label, _res: r };
  }
  return { other: true, checkable: false, id: r.sampleId ?? `gone:${r.rank}`, name: t(r.state === "stale" ? "search.row.stale" : "search.row.deleted"), _res: r, dead: true };
}

/** 检索按钮的默认方式随用途（UI_PLAN §2.1）：语音/未分类 → 节奏检索；调谐 → 音高检索；非调谐 → 瞬态筛选 */
export const HUNT: Record<string, ComposerMode> = { all: "speech", speech: "speech", unclassified: "speech", pitched: "pitch", unpitched: "transient" };

/** 试听选项：舞台上的临时方案、纯 mora 与声音（所有者 2026-10-08）；列表与右键 = 近快、原节奏、原声 */
export interface AuditionOpts {
  sound?: RhythmSound;
  plan?: RhythmPlan;
  mora?: boolean;
  longVowel?: boolean;
}

/** 有效标签的显示（04 §4.2.9 分面）：“人物 京子”“作品 Yuru Yuri”；其他标签原样显示为“#标签”；只有本地标签能在这里删 */
export function tagChip(tg: EffectiveTag): ChipItem {
  const value = tg.facet === "other" ? `#${tg.tag}` : tg.tag.slice(tg.tag.indexOf(":") + 1);
  return {
    id: tg.tag,
    k: tg.facet === "other" ? undefined : t(`facet.${tg.facet}`),
    v: value,
    readOnly: tg.provenance !== "local",
    lang: tg.facet === "person" ? "ja" : undefined,
    // 统一的来源小标记（07 §7.4）：本地 / 区段 / 原片 / 自动
    mark: t(`tag.prov.${tg.provenance}`),
    title: tg.tag,
  };
}
/** 标签 → 范围行的分面值（人物取名字；其他分面取冒号后；“其他”= 完整标签） */
export function facetValue(tg: EffectiveTag): string {
  return tg.facet === "other" ? tg.tag : tg.tag.slice(tg.tag.indexOf(":") + 1);
}
