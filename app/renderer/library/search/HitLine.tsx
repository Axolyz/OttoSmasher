import { DragMark, FileDrag } from "../../components/FileDrag";
import { AudioButton, type AudioFile } from "../../components/AudioButton";
// 命中的呈现（UI_PLAN §2.4、03 §3.4.4；原型 itemHtml 的 hitline / hchips）：
// 行下一条命中时间线（绿 = 严格、琥珀 = 近似；悬停看证据；单击 = 定位）；当前行展开命中小卡：▶ 左键原声、右键卡拍（该命中证据所选的方案）+「前后 0.3 s」。
import { Play, Square } from "lucide-react";
import { useState } from "react";
import type { ResultHeader, ResultHit } from "../../api/types";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Controls";
import { seconds } from "../../format";
import { t } from "../../i18n";
import s from "./Search.module.css";

const CHIPS = 3;

export function hitDragLabel(hit: ResultHit, start: number): string {
  const ev = hit.evidence;
  const scope = !ev || ev.scope < 0 ? t("search.hit.dragWhole")
    : ev.planStart == null || ev.planEnd == null ? t("search.hit.dragPhrase")
    : t("search.hit.dragPhraseRange", { a: seconds(ev.planStart - start), b: seconds(ev.planEnd - start) });
  return t("search.hit.dragPlan", { scope, plan: t(`rhythm.plan.${ev?.plan ?? "near_fast"}`) });
}

export function evidenceText(h: ResultHit, kind: ResultHeader["kind"]): string {
  if (kind === "pronunciation") return h.pronunciation!.sounds.map((x) => x.label).join(" ");
  if (kind === "pitch") {
    const parts = [t("search.hit.score", { v: h.score.toFixed(1) })];
    if (h.octave) parts.push(t("search.hit.octave", { n: h.octave > 0 ? `+${h.octave}` : String(h.octave) }));
    if (h.ratio != null && Math.abs(h.ratio - 1) > 1e-6) parts.push(t("search.hit.ratio", { v: h.ratio.toFixed(2) }));
    return parts.join(" · ");
  }
  const ev = h.evidence;
  if (!ev) return t("search.hit.free");
  const parts = [ev.strict ? t("search.hit.strict") : t("search.hit.approx")];
  if (ev.speed != null) parts.push(`${ev.speed.toFixed(2)}×`);
  if (ev.plan) parts.push(t(`rhythm.plan.${ev.plan}`));
  return parts.join(" · ");
}

export function evidenceDetail(h: ResultHit, kind: ResultHeader["kind"]): string {
  const ev = h.evidence;
  if (kind === "pitch" || !ev) return evidenceText(h, kind);
  return [
    evidenceText(h, kind),
    t("search.hit.error", { v: ev.error.toFixed(3) }),
    t("search.hit.target", {
      max: (ev.maxDeviation * 100).toFixed(2), mean: (ev.meanDeviation * 100).toFixed(2),
      density: ev.density.toFixed(3), bpm: ev.bpm.toFixed(2), deform: ev.deform.toFixed(3),
    }),
    ev.speed != null ? t("search.hit.speedCost", { v: Math.abs(Math.log2(ev.speed)).toFixed(3) }) : "",
    ev.changed ? t("search.hit.rests", { n: ev.changed }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function HitLine(props: {
  hits: ResultHit[];
  kind: ResultHeader["kind"];
  start: number;
  duration: number;
  focusIndex: number | null;
  disabled?: boolean;
  onLocate: (i: number) => void;
  planFile?: (i: number) => AudioFile;
  onMenu: (i: number, e: { clientX: number; clientY: number }) => void;
}) {
  const d = Math.max(1e-6, props.duration);
  return (
    <div className={s.hitline} data-testid="hitline">
      <div className={s.hitbg}>
        {props.hits.map((h, i) => (
          <FileDrag key={i} file={props.planFile?.(i)} secondary={props.planFile ? (at) => props.onMenu(i, at) : undefined}>
            <button
              type="button"
              className={s.hit}
              data-approx={(props.kind === "speech" && h.evidence && !h.evidence.strict) || undefined}
              data-on={props.focusIndex === i || undefined}
              disabled={props.disabled}
              style={{ left: `${((h.start - props.start) / d) * 100}%`, width: `${Math.max(0.6, ((h.end - h.start) / d) * 100)}%` }}
              title={`${t("search.hit.range", { a: (h.start - props.start).toFixed(2), b: (h.end - props.start).toFixed(2) })} · ${evidenceDetail(h, props.kind)}${props.kind === "speech" ? ` · ${hitDragLabel(h, props.start)} · ${t("search.hit.dragBoth")}` : ""}`}
              data-hit-drag={props.planFile ? i : undefined}
              onClick={(e) => {
                e.stopPropagation();
                props.onLocate(i);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                props.onMenu(i, e);
              }}
              data-testid="hit"
            />
          </FileDrag>
        ))}
      </div>
      <span className={s.hitcount}>{t("search.hit.count", { n: props.hits.length })}</span>
    </div>
  );
}

export function HitChips(props: {
  hits: ResultHit[];
  kind: ResultHeader["kind"];
  start: number;
  focusIndex: number | null;
  playing: number | null;
  pad: boolean;
  onPad: (v: boolean) => void;
  file: (i: number) => AudioFile;
  onPlay: (i: number, version: "original" | "stretched") => void;
  onLocate: (i: number) => void;
  planFile?: (i: number) => AudioFile;
  onMenu: (i: number, e: { clientX: number; clientY: number }) => void;
}) {
  // 默认列前 3 个，可展开其余（03 §3.4.4）；当前定位的那处总是列出
  const [all, setAll] = useState(false);
  const shown = props.hits.map((h, i) => [h, i] as const).filter(([, i]) => all || i < CHIPS || i === props.focusIndex);
  return (
    <div className={s.chips} data-hit-chips="" data-testid="hit-chips">
      {shown.map(([h, i]) => (
        <FileDrag key={i} file={props.planFile?.(i)} secondary={props.planFile ? (at) => props.onMenu(i, at) : undefined}>
          <span
            className={s.hc}
            data-on={props.focusIndex === i || undefined}
            onClick={(e) => {
              e.stopPropagation();
              props.onLocate(i);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              props.onMenu(i, e);
            }}
            data-testid="hit-chip"
            data-hit-drag={props.planFile ? i : undefined}
            title={props.planFile ? `${hitDragLabel(h, props.start)} · ${t("search.hit.dragBoth")}` : undefined}
          >
            <AudioButton file={props.file(i)} secondary={props.kind === "speech" ? () => props.onPlay(i, "stretched") : undefined}
              size="sm"
              variant="flat"
              icon={props.playing === i ? <Square /> : <Play />}
              title={t(props.kind === "pronunciation" ? "search.hit.listen" : props.kind === "pitch" ? "search.hit.playPitch" : "search.hit.play")}
              onPress={() => props.onPlay(i, "original")}
              data-testid="hit-play"
            />
            <span className="num">{t("search.hit.range", { a: (h.start - props.start).toFixed(2), b: (h.end - props.start).toFixed(2) })}</span>
            <span className={s.ev} data-approx={(props.kind === "speech" && h.evidence && !h.evidence.strict) || undefined} title={evidenceDetail(h, props.kind)}>
              {evidenceText(h, props.kind)}
            </span>
            {props.planFile && <DragMark />}
          </span>
        </FileDrag>
      ))}
      {props.hits.length > CHIPS ? (
        <Button size="sm" variant="flat" onPress={() => setAll((v) => !v)} data-testid="hit-more">
          {all ? t("search.hit.fewer") : t("search.hit.more", { n: props.hits.length - CHIPS })}
        </Button>
      ) : null}
      {props.kind === "speech" ? (
        <Checkbox isSelected={props.pad} onChange={props.onPad} label={t("search.hit.pad")}>
          <span className={s.hint}>{t("search.hit.pad")}</span>
        </Checkbox>
      ) : null}
    </div>
  );
}
